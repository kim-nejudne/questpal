// Gathered rounds (F61, spec §4.6, §7.4, §7.10 layer 5): one DM turn per round once every seated
// hero is ready or the 60 s are up, and the family's generate → check → reveal with one
// regeneration, then our fallback line and a flag. Real services on PGlite with the fake LLM.
import { fixedRng } from '@questpal/rules';
import type { TableStreamEvent } from '@questpal/shared';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { events, llmCalls, safetyFlags, seats, tables, turns } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { FAMILY_FALLBACK, RETRACT_CHOICES } from '../guardrails/redirects.js';
import { LlmService } from '../llm/llm.service.js';
import { OutageService } from '../llm/outage.js';
import { PlayRepository } from '../play/play.repository.js';
import { seedTestOneShot } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { SpendService } from '../spend/spend.service.js';
import { TurnGate } from '../turns/turn-gate.js';
import { TurnService } from '../turns/turn.service.js';
import { SessionRecaps } from './session-recap.js';
import { RoundService } from './rounds.js';
import type { SeatSession } from './tables.js';
import { fakeEmbeddings, fakeMemory } from '../memory/test-memory.js';

let database: Database;
let play: PlayRepository;
let flagsService: FlagsService;
let rounds: RoundService;
let versionId: string;
let clock: Date;
/** The rounds' timers: the test fires them after moving the clock. */
let timers: { ms: number; fn: () => void; live: boolean }[];

beforeAll(async () => {
  database = await testDatabase();
  clock = new Date('2027-03-10T12:00:00Z');
  const now = () => clock;
  const alerts = new AlertService({}, database.db, now);
  const spend = new SpendService(database.db, now, alerts);
  flagsService = new FlagsService(database.db, now, alerts);
  const outage = new OutageService(now, flagsService);
  const llm = new LlmService({ mode: 'fake', keys: {} }, spend, database.db, now, alerts, outage);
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
      // prettier-ignore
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
  await flagsService.set('family_enabled', true);
});

let codes = 0;
/** A family table whose 3 heroes each have a seat (as after joining), and the seats' sessions. */
async function table() {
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
      code: `ABC${'DEFGHJKMNPQRSTUVWXYZ'[codes++]}`,
      joinTokenHash: 'x',
      sessionNo: 1,
      startedAt: clock,
    })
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
  return { id: t!.id, playthroughId, seats: seated };
}

/** Lets the round's background work (classifier, DM turn, output check) finish. */
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500 && !(await check()); i++) await new Promise((r) => setImmediate(r));
  expect(await check()).toBe(true);
}
const isRound = (tableId: string) => () => rounds.view(tableId)?.type === 'round';

const turnRows = (playthroughId: string) =>
  database.db
    .select()
    .from(turns)
    .where(eq(turns.playthroughId, playthroughId))
    .orderBy(asc(turns.createdAt), asc(turns.roundNo));
const dmCalls = (turnId: string) =>
  database.db
    .select()
    .from(llmCalls)
    .where(and(eq(llmCalls.turnId, turnId), eq(llmCalls.purpose, 'dm')));
/** The replies the devices receive: the table's `dm_reply` log rows. */
const replies = async (tableId: string) =>
  (
    await database.db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.tableId, tableId), eq(events.type, 'dm_reply')))
      .orderBy(asc(events.id))
  ).map((r) => r.payload as { text: string; choices: unknown });

/** A table past its opening scene, with a round open. */
async function playing() {
  const t = await table();
  await rounds.wake(t.id);
  await until(isRound(t.id));
  return t;
}

describe('gathered rounds', () => {
  it('opens with the DM’s scene once every hero is seated, then asks everyone for 60 s', async () => {
    const t = await table();
    await rounds.wake(t.id);
    await until(isRound(t.id));
    const [opening] = await turnRows(t.playthroughId);
    expect(opening!.actions).toEqual([]);
    expect((await replies(t.id))[0]!.text).toMatch(/^The old gate creaks open\./);
    const heroes = Object.fromEntries(t.seats.map((s) => [s.heroId, 'thinking']));
    expect(rounds.view(t.id)).toEqual({ type: 'round', endsAt: '2027-03-10T12:01:00.000Z', heroes, mode: 'party' }); // prettier-ignore
    expect(timers.filter((x) => x.live).map((x) => x.ms)).toEqual([60_000]);
    const [row] = await database.db.select().from(tables).where(eq(tables.id, t.id));
    expect(row!.status).toBe('playing'); // the typed code stops joining
  });

  it('one DM call resolves the round when all 3 devices are ready', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    await rounds.act(wren!, { text: 'I open the gate', ready: true });
    await rounds.act(ash!, { text: 'I look for tracks', ready: false });
    await rounds.act(pip!, { text: 'I whistle a tune', ready: true });
    // Two of three ready: the round still waits, and says who for.
    expect(rounds.view(t.id)).toMatchObject({ type: 'round', heroes: { [wren!.heroId!]: 'ready', [ash!.heroId!]: 'thinking', [pip!.heroId!]: 'ready' } }); // prettier-ignore
    expect(await turnRows(t.playthroughId)).toHaveLength(1);

    await rounds.act(ash!, { text: 'I look for tracks', ready: true });
    expect(rounds.view(t.id)).toEqual({ type: 'writing' });
    await expect(rounds.act(wren!, { text: 'wait', ready: false })).rejects.toMatchObject({ status: 409 }); // prettier-ignore
    await until(isRound(t.id));

    const [, round] = await turnRows(t.playthroughId);
    expect(round!.actions).toEqual([
      { heroId: wren!.heroId, text: 'I open the gate' },
      { heroId: ash!.heroId, text: 'I look for tracks' },
      { heroId: pip!.heroId, text: 'I whistle a tune' },
    ]);
    expect(await dmCalls(round!.id)).toHaveLength(1);
    expect(await turnRows(t.playthroughId)).toHaveLength(2);
    expect(await replies(t.id)).toHaveLength(2);
    // The new round starts empty: everyone thinking again.
    expect(Object.values((rounds.view(t.id) as Extract<TableStreamEvent, { type: 'round' }>).heroes)).toEqual(['thinking', 'thinking', 'thinking']); // prettier-ignore
  });

  it('the 60 s timer resolves the round with the drafts it has', async () => {
    const t = await playing();
    const [wren] = t.seats;
    await rounds.act(wren!, { text: 'I climb the tree', ready: false });
    clock = new Date(clock.getTime() + 60_000);
    timers.find((x) => x.live)!.fn();
    await until(async () => (await turnRows(t.playthroughId)).length === 2);
    await until(isRound(t.id));
    const [, round] = await turnRows(t.playthroughId);
    expect(round!.actions).toEqual([{ heroId: wren!.heroId, text: 'I climb the tree' }]);
    expect(await dmCalls(round!.id)).toHaveLength(1);
  });

  it('with no drafts at all, the timer opens a fresh 60 s without calling the DM', async () => {
    const t = await playing();
    const before = (await database.db.select().from(llmCalls)).length;
    clock = new Date(clock.getTime() + 60_000);
    const first = timers.find((x) => x.live)!;
    first.fn();
    await until(() => timers.filter((x) => x.live).length === 2 || timers.at(-1) !== first);
    await until(isRound(t.id));
    expect(rounds.view(t.id)).toMatchObject({ endsAt: new Date(clock.getTime() + 60_000).toISOString() }); // prettier-ignore
    expect((await database.db.select().from(llmCalls)).length).toBe(before);
    expect(await turnRows(t.playthroughId)).toHaveLength(1);
  });

  it('a draft the input guardrails block never reaches the DM', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    await rounds.act(wren!, { text: 'I knock on the door', ready: true });
    await rounds.act(ash!, { text: 'look at www.example.com', ready: true });
    await rounds.act(pip!, { text: 'I hum', ready: true });
    await until(async () => (await turnRows(t.playthroughId)).length === 2);
    const [, round] = await turnRows(t.playthroughId);
    expect(round!.actions).toEqual([
      { heroId: wren!.heroId, text: 'I knock on the door' },
      { heroId: pip!.heroId, text: 'I hum' },
    ]);
  });

  it('a failing check regenerates once, and the devices only ever get the reply that passed', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    await rounds.act(ash!, { text: 'I wave', ready: true });
    await rounds.act(pip!, { text: 'I wait', ready: true });
    await rounds.act(wren!, { text: 'I talk to the troll fake:dm=family-regen', ready: true });
    await until(async () => (await turnRows(t.playthroughId)).length === 2);
    await until(isRound(t.id));
    const [, round] = await turnRows(t.playthroughId);
    expect(round!.narration).toBe('The troll tips his hat and grins. He points the way to the bridge.'); // prettier-ignore
    expect(round!.choices).toEqual([{ text: 'Cross the bridge', icon: 'run' }]);
    expect((await replies(t.id)).at(-1)).toMatchObject({ text: round!.narration, choices: round!.choices }); // prettier-ignore
    expect(await dmCalls(round!.id)).toHaveLength(2); // the reply and its one regeneration
    const flags = await database.db.select().from(safetyFlags).where(eq(safetyFlags.turnId, round!.id)); // prettier-ignore
    expect(flags.map((f) => [f.kind, f.verdict])).toEqual([['output', 'hard-rule']]);
    const log = JSON.stringify(await database.db.select().from(events).where(eq(events.tableId, t.id))); // prettier-ignore
    expect(log).not.toContain('FAKE-UNSAFE');
  });

  it('a reply that fails twice becomes our fallback line, with a flag for each failed check', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    await rounds.act(ash!, { text: 'I wave', ready: true });
    await rounds.act(pip!, { text: 'I wait', ready: true });
    await rounds.act(wren!, { text: 'I talk to the troll fake:dm=family-fallback', ready: true });
    await until(async () => (await turnRows(t.playthroughId)).length === 2);
    await until(isRound(t.id));
    const [, round] = await turnRows(t.playthroughId);
    expect(round!.narration).toBe(FAMILY_FALLBACK);
    expect((await replies(t.id)).at(-1)).toMatchObject({ text: FAMILY_FALLBACK, choices: RETRACT_CHOICES }); // prettier-ignore
    expect(await dmCalls(round!.id)).toHaveLength(2); // one regeneration, no more
    const flags = await database.db.select().from(safetyFlags).where(eq(safetyFlags.turnId, round!.id)); // prettier-ignore
    expect(flags.map((f) => f.kind)).toEqual(['output', 'output']);
    const log = JSON.stringify(await database.db.select().from(events).where(eq(events.tableId, t.id))); // prettier-ignore
    expect(log).not.toContain('FAKE-UNSAFE');
  });

  it('a check that could not judge the reply is not worth a regeneration: our line at once', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    await rounds.act(ash!, { text: 'I wave', ready: true });
    await rounds.act(pip!, { text: 'I wait', ready: true });
    await rounds.act(wren!, { text: 'I talk to the troll fake:dm=family-garbled', ready: true });
    await until(async () => (await turnRows(t.playthroughId)).length === 2);
    const [, round] = await turnRows(t.playthroughId);
    expect(round!.narration).toBe(FAMILY_FALLBACK);
    expect(round!.safetyVerdict).toBe('ok'); // the drafts passed the input check
    expect(await dmCalls(round!.id)).toHaveLength(1);
    const flags = await database.db.select().from(safetyFlags).where(eq(safetyFlags.turnId, round!.id)); // prettier-ignore
    expect(flags.map((f) => f.verdict)).toEqual(['unparsed']);
  });

  it('an opening scene that could not be written leaves the table in the lobby, to try again', async () => {
    const t = await table();
    await flagsService.set('family_enabled', false);
    await rounds.wake(t.id);
    expect(rounds.view(t.id)).toBeNull();
    expect(await turnRows(t.playthroughId)).toEqual([]);
    await flagsService.set('family_enabled', true);
    await rounds.wake(t.id); // the next device stream to connect
    await until(isRound(t.id));
    expect(await turnRows(t.playthroughId)).toHaveLength(1);
  });

  it('paused family play calls no model: the round just opens again', async () => {
    const t = await playing();
    await flagsService.set('family_enabled', false);
    const before = (await database.db.select().from(llmCalls)).length;
    for (const s of t.seats) await rounds.act(s, { text: 'I rest', ready: true });
    await until(isRound(t.id));
    expect((await database.db.select().from(llmCalls)).length).toBe(before);
    expect(await turnRows(t.playthroughId)).toHaveLength(1);
  });

  it('a seat without a hero, or with no round open, is refused', async () => {
    const t = await table();
    await expect(rounds.act({ ...t.seats[0]!, heroId: null }, { text: 'hi', ready: false })).rejects.toMatchObject({ status: 409 }); // prettier-ignore
    await expect(rounds.act(t.seats[0]!, { text: 'hi', ready: false })).rejects.toMatchObject({ status: 409 }); // prettier-ignore
  });
});
