// Combat order and spotlight (F62, spec §4.6 Combat, §8 Spotlight hints): in a fight only the hero
// on turn sends, the others draft and their drafts wait for their turn; a spotlight asks only the
// heroes the DM named; heroes who acted least get named to the DM. Real services on PGlite with the
// fake LLM, as in rounds.test.ts.
import { fixedRng, type Command } from '@questpal/rules';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { seats, tables, turns } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { LlmService } from '../llm/llm.service.js';
import { OutageService } from '../llm/outage.js';
import { PlayRepository } from '../play/play.repository.js';
import { seedTestOneShot } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { SpendService } from '../spend/spend.service.js';
import { TurnGate } from '../turns/turn-gate.js';
import { TurnService } from '../turns/turn.service.js';
import { NOT_YOUR_TURN, RoundService } from './rounds.js';
import { SessionRecaps } from './session-recap.js';
import type { SeatSession } from './tables.js';
import { countSpotlight, quietHeroes, whoActs } from './turn-order.js';
import { fakeEmbeddings, fakeMemory } from '../memory/test-memory.js';

let database: Database;
let play: PlayRepository;
let flagsService: FlagsService;
let rounds: RoundService;
let versionId: string;
let clock: Date;
let timers: { ms: number; fn: () => void; live: boolean }[];
/** The DM script the next family turns play (fake mode); `dm` when unset. */
let scenario: string | undefined;
/** The user message of every DM call, for the spotlight hint. */
let dmPrompts: string[];

beforeAll(async () => {
  database = await testDatabase();
  clock = new Date('2027-03-10T12:00:00Z');
  const now = () => clock;
  const alerts = new AlertService({}, database.db, now);
  const spend = new SpendService(database.db, now, alerts);
  flagsService = new FlagsService(database.db, now, alerts);
  const outage = new OutageService(now, flagsService);
  const llm = new LlmService({ mode: 'fake', keys: {} }, spend, database.db, now, alerts, outage);
  const call = llm.call.bind(llm);
  llm.call = (req) => {
    if (req.purpose === 'dm') dmPrompts.push(JSON.stringify(req.messages.at(-1)?.content));
    return call(req);
  };
  const hub = new TableHub();
  play = new PlayRepository(database.db, hub);
  const turnService = new TurnService(flagsService, llm, play, fixedRng(3), new OutputGuard(llm, database.db), fakeMemory(database.db)); // prettier-ignore
  const recaps = new SessionRecaps(
    database.db,
    now,
    llm,
    new OutputGuard(llm, database.db),
    play,
    flagsService,
    fakeEmbeddings(),
  );
  const run = turnService.run.bind(turnService);
  turnService.run = (id, actions, opts) => run(id, actions, scenario ? { ...opts, scenario } : opts); // prettier-ignore
  rounds = new RoundService(
    database.db,
    now,
    hub,
    turnService,
    new TurnGate(),
    new InputGuard(llm, database.db),
    flagsService,
    alerts,
    (ms, fn) => {
      const t = { ms, fn, live: true };
      timers.push(t);
      return () => (t.live = false);
    },
    recaps,
  );
  versionId = await seedTestOneShot(database.db);
});
afterAll(() => database.close());
beforeEach(async () => {
  timers = [];
  scenario = undefined;
  dmPrompts = [];
  await flagsService.set('family_enabled', true);
});

let codes = 0;
/** A table of Wren, Ash and Pip, each seated, past the DM's opening scene with a round open. */
async function playing() {
  const playthroughId = await play.create({
    campaignVersionId: versionId,
    ageGroup: '9-10',
    heroes: [
      { name: 'Wren', archetype: 'protector' },
      { name: 'Ash', archetype: 'sharpshooter' },
      { name: 'Pip', archetype: 'trickster' },
    ],
  });
  const { state } = await play.load(playthroughId);
  const [t] = await database.db
    .insert(tables)
    .values({
      playthroughId,
      code: `CMB${'DEFGHJKMNPQRSTUVWXYZ'[codes++]}`,
      joinTokenHash: 'x',
      sessionNo: 1,
      startedAt: clock,
    }) // prettier-ignore
    .returning();
  const seated: SeatSession[] = [];
  for (const [i, h] of state.heroes.entries()) {
    const [s] = await database.db
      .insert(seats)
      .values({
        tableId: t!.id,
        seatNo: i + 1,
        heroId: h.id,
        tokenHash: `${t!.id}-${i}`,
        expiresAt: new Date(clock.getTime() + 3_600_000),
      }) // prettier-ignore
      .returning();
    seated.push({ seatId: s!.id, tableId: t!.id, seatNo: i + 1, heroId: h.id });
  }
  await rounds.wake(t!.id);
  await until(() => rounds.view(t!.id)?.type === 'round');
  return { id: t!.id, playthroughId, seats: seated };
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500 && !(await check()); i++) await new Promise((r) => setImmediate(r));
  expect(await check()).toBe(true);
}
const turnRows = (playthroughId: string) =>
  database.db.select().from(turns).where(eq(turns.playthroughId, playthroughId)).orderBy(asc(turns.createdAt), asc(turns.roundNo)); // prettier-ignore
const view = (tableId: string) => rounds.view(tableId) as { mode: string; heroes: Record<string, string> }; // prettier-ignore
/** The 60 s run out on the open round; waits for whatever it starts (a DM turn or a fresh round). */
async function timeUp(t: { id: string; playthroughId: string }) {
  const before = (await turnRows(t.playthroughId)).length;
  const live = timers.filter((x) => x.live);
  clock = new Date(clock.getTime() + 60_000);
  live.at(-1)!.fn();
  await until(async () => rounds.view(t.id)?.type === 'round' && timers.some((x) => x.live && !live.includes(x))); // prettier-ignore
  return (await turnRows(t.playthroughId)).slice(before);
}
async function apply(playthroughId: string, command: Command) {
  const r = await play.apply(playthroughId, command, fixedRng(3));
  if ('rejected' in r) throw new Error(r.rejected);
}

describe('combat order', () => {
  it('only the hero on turn sends; the others’ Ready is refused and their drafts wait for their turn', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats as [SeatSession, SeatSession, SeatSession];
    await apply(t.playthroughId, { type: 'move_party', locationId: 'cave' });
    await apply(t.playthroughId, { type: 'start_combat', encounterId: 'e1' });
    await timeUp(t); // the fight's first round opens: Wren's turn
    expect(view(t.id)).toMatchObject({ mode: 'combat', heroes: { [wren.heroId!]: 'thinking', [ash.heroId!]: 'waiting', [pip.heroId!]: 'waiting' } }); // prettier-ignore

    // Out of turn: Send is refused, but the draft is kept.
    await expect(rounds.act(ash, { text: 'I shoot the goblin', ready: true })).rejects.toMatchObject({ status: 409, response: { error: NOT_YOUR_TURN } }); // prettier-ignore
    await rounds.act(pip, { text: 'I hide behind a rock', ready: false });
    expect(view(t.id).heroes[ash.heroId!]).toBe('waiting');

    // Wren's Send alone resolves the round with Wren's action only.
    await rounds.act(wren, { text: 'I swing my sword', ready: true });
    await until(async () => (await turnRows(t.playthroughId)).length === 2 && rounds.view(t.id)?.type === 'round'); // prettier-ignore
    const [, wrens] = await turnRows(t.playthroughId);
    expect(wrens!.actions).toEqual([{ heroId: wren.heroId, text: 'I swing my sword' }]);

    // Ash's turn: the kept draft is what the 60 s resolve with; Pip's still waits.
    expect(view(t.id)).toMatchObject({ mode: 'combat', heroes: { [wren.heroId!]: 'waiting', [ash.heroId!]: 'thinking', [pip.heroId!]: 'waiting' } }); // prettier-ignore
    await expect(rounds.act(wren, { text: 'again!', ready: true })).rejects.toMatchObject({ status: 409 }); // prettier-ignore
    const [ashs] = await timeUp(t);
    expect(ashs!.actions).toEqual([{ heroId: ash.heroId, text: 'I shoot the goblin' }]);

    // Pip's turn, with the draft from two rounds ago.
    expect(view(t.id).heroes[pip.heroId!]).toBe('thinking');
    const [pips] = await timeUp(t);
    expect(pips!.actions).toEqual([{ heroId: pip.heroId, text: 'I hide behind a rock' }]);

    // The monsters' turn is the DM's: the next device asked is Wren's again.
    expect(view(t.id)).toMatchObject({ mode: 'combat', heroes: { [wren.heroId!]: 'thinking' } });
  });

  it('a turn with no draft at 60 s waits on the same hero, with no DM call', async () => {
    const t = await playing();
    await apply(t.playthroughId, { type: 'move_party', locationId: 'cave' });
    await apply(t.playthroughId, { type: 'start_combat', encounterId: 'e1' });
    await timeUp(t);
    const calls = dmPrompts.length;
    expect(await timeUp(t)).toEqual([]);
    expect(dmPrompts.length).toBe(calls);
    expect(view(t.id).heroes[t.seats[0]!.heroId!]).toBe('thinking');
  });
});

describe('spotlight', () => {
  it('a spotlight the DM names asks only those heroes; nobody taking it opens the round to all', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats as [SeatSession, SeatSession, SeatSession];
    scenario = 'eval-spotlight'; // end_turn: next { mode: spotlight, heroIds: [Ash] }
    for (const s of [wren, ash, pip]) await rounds.act(s, { text: 'I look around', ready: true });
    await until(async () => (await turnRows(t.playthroughId)).length === 2 && rounds.view(t.id)?.type === 'round'); // prettier-ignore
    scenario = undefined;
    expect(view(t.id)).toMatchObject({ mode: 'spotlight', heroes: { [wren.heroId!]: 'waiting', [ash.heroId!]: 'thinking', [pip.heroId!]: 'waiting' } }); // prettier-ignore
    await expect(rounds.act(wren, { text: 'me too', ready: true })).rejects.toMatchObject({ status: 409 }); // prettier-ignore

    expect(await timeUp(t)).toEqual([]);
    expect(view(t.id)).toMatchObject({ mode: 'party', heroes: { [wren.heroId!]: 'thinking', [ash.heroId!]: 'thinking', [pip.heroId!]: 'thinking' } }); // prettier-ignore
  });

  it('counts rounds acted per hero and names the quiet ones to the DM', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats as [SeatSession, SeatSession, SeatSession];
    const counts = async () =>
      (
        await database.db
          .select()
          .from(tables)
          .where(and(eq(tables.id, t.id)))
      )[0]!.spotlightCounts;
    for (let i = 0; i < 2; i++) {
      await rounds.act(wren, { text: `I climb tree ${i}`, ready: false });
      await timeUp(t);
    }
    expect(await counts()).toEqual({ [wren.heroId!]: 2 });
    expect(dmPrompts.some((p) => p.includes('Spotlight hint'))).toBe(false); // a gap of 1 is fine

    await rounds.act(wren, { text: 'I climb again', ready: false });
    await rounds.act(ash, { text: 'I wave', ready: false });
    await timeUp(t);
    expect(dmPrompts.at(-1)).toContain('Spotlight hint: give Ash, Pip a moment to shine.');
    expect(await counts()).toEqual({ [wren.heroId!]: 3, [ash.heroId!]: 1 });

    // Ash caught up to within 2: only Pip is named.
    await rounds.act(ash, { text: 'I wave again', ready: false });
    await timeUp(t);
    await rounds.act(pip, { text: 'I sing', ready: false });
    await timeUp(t);
    expect(dmPrompts.at(-1)).toContain('Spotlight hint: give Pip a moment to shine.');
    expect(await counts()).toEqual({ [wren.heroId!]: 3, [ash.heroId!]: 2, [pip.heroId!]: 1 });
  });
});

describe('who a round asks', () => {
  const party = ['w', 'a', 'p'];
  it('in a fight, the hero on turn; a monster’s or an unseated hero’s turn goes to the next device', () => {
    const order = ['w', 'a', 'p', 'g1', 'g2'];
    expect(whoActs({ order, turn: 1 }, party)).toEqual({ mode: 'combat', actors: ['a'] });
    expect(whoActs({ order, turn: 3 }, party)).toEqual({ mode: 'combat', actors: ['w'] });
    expect(whoActs({ order, turn: 0 }, ['a', 'p'])).toEqual({ mode: 'combat', actors: ['a'] });
    // A fight outranks the DM's spotlight.
    expect(whoActs({ order, turn: 2 }, party, { mode: 'spotlight', heroIds: ['w'] }).actors).toEqual(['p']); // prettier-ignore
  });
  it('a spotlight on seated heroes only, else everyone', () => {
    expect(whoActs(null, party, { mode: 'spotlight', heroIds: ['p', 'x'] })).toEqual({ mode: 'spotlight', actors: ['p'] }); // prettier-ignore
    expect(whoActs(null, party, { mode: 'spotlight', heroIds: ['x'] })).toEqual({ mode: 'party', actors: party }); // prettier-ignore
    expect(whoActs(null, party, { mode: 'party', heroIds: [] })).toEqual({ mode: 'party', actors: party }); // prettier-ignore
  });
  it('quiet heroes are 2 rounds behind the busiest', () => {
    expect(quietHeroes({}, party)).toEqual([]);
    expect(quietHeroes({ w: 1 }, party)).toEqual([]);
    expect(quietHeroes({ w: 3, a: 1, p: 2 }, party)).toEqual(['a']);
    expect(quietHeroes({ x: 9 }, party)).toEqual([]); // a hero who left doesn't count
    expect(countSpotlight({ w: 1 }, ['w', 'a', 'a'])).toEqual({ w: 2, a: 1 });
  });
});
