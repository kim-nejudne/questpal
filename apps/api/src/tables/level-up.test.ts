// Chapter end, level-up and rests at the table (F65, spec §4.6 Chapter end, §7.6): every hero gets
// +2 max HP from the engine, then each seat picks +1 stat or one more once-per-rest move use, straight
// to the engine. Real services on PGlite with the fake LLM, as in seat-actions.test.ts.
import { fixedRng, type Command, type Rng } from '@questpal/rules';
import { SeatLevelUp } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { families, heroes, kidProfiles, seats, tables } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { LlmService } from '../llm/llm.service.js';
import { OutageService } from '../llm/outage.js';
import { PlayRepository } from '../play/play.repository.js';
import { readFileSync } from 'node:fs';
import { seedLibraryCampaign } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { SpendService } from '../spend/spend.service.js';
import { TurnGate } from '../turns/turn-gate.js';
import { TurnService } from '../turns/turn.service.js';
import { SessionRecaps } from './session-recap.js';
import { RoundService } from './rounds.js';
import { NOT_IN_ROUND, SeatActions } from './seat-actions.js';
import { JoinLimits, TablesService, type SeatSession } from './tables.js';
import { fakeEmbeddings, fakeMemory } from '../memory/test-memory.js';

let database: Database;
let play: PlayRepository;
let flagsService: FlagsService;
let rounds: RoundService;
let actions: SeatActions;
let versionId: string;
let clock: Date;
let timers: { ms: number; fn: () => void; live: boolean }[];
/** The server's dice for the seat actions: every die shows `face` (capped by its sides). */
let face = 5;
const serverRng: Rng = (sides) => Math.min(face, sides);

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
      const t = { ms, fn, live: true };
      timers.push(t);
      return () => (t.live = false);
    },
    recaps,
  );
  const tablesService = new TablesService(database.db, now, hub, new JoinLimits(now), recaps);
  actions = new SeatActions(play, rounds, tablesService, serverRng);
  versionId = await seedLibraryCampaign(database.db, twoChapters());
});
afterAll(() => database.close());
beforeEach(async () => {
  timers = [];
  face = 5;
  await flagsService.set('family_enabled', true);
});

/** The test one-shot with a second chapter, so the first chapter's end doesn't end the adventure. */
function twoChapters() {
  const url = new URL('../../../../packages/shared/fixtures/test-oneshot.json', import.meta.url);
  const c = JSON.parse(readFileSync(url, 'utf8'));
  const [ch1] = c.chapters;
  c.meta.id = 'test-two-chapters';
  c.chapters.push({ ...ch1, id: 'ch2', number: 2, title: 'Up the Hill', lootBudget: { gold: 5, itemIds: [] } }); // prettier-ignore
  c.locations.push({ ...c.locations[1], id: 'hill', name: 'Hill', chapterId: 'ch2', connections: ['cave'] }); // prettier-ignore
  c.encounters.push({ ...c.encounters[0], id: 'e2', chapterId: 'ch2' });
  return c;
}

let codes = 0;
/**
 * A table of Wren (protector), Ash (sharpshooter) and Pip (trickster, whose parent turned real dice
 * on), each seated, past the DM's opening scene with a party round open.
 */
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
  const [family] = await database.db.insert(families).values({ name: 'Test' }).returning();
  const [kid] = await database.db
    .insert(kidProfiles)
    .values({
      familyId: family!.id,
      nickname: 'Pip',
      ageGroup: '9-10',
      avatarId: 'star',
      realDice: true,
    }) // prettier-ignore
    .returning();
  await database.db.update(heroes).set({ kidProfileId: kid!.id }).where(eq(heroes.id, state.heroes[2]!.id)); // prettier-ignore
  const [t] = await database.db
    .insert(tables)
    .values({
      playthroughId,
      code: `LVL${'DEFGHJKMNPQRSTUVWXYZ'[codes++]}`,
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
  return { id: t!.id, playthroughId, seats: seated as [SeatSession, SeatSession, SeatSession] };
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500 && !(await check()); i++) await new Promise((r) => setImmediate(r));
  expect(await check()).toBe(true);
}
async function apply(playthroughId: string, command: Command) {
  const r = await play.apply(playthroughId, command, fixedRng(3, 3, 3, 3));
  if ('rejected' in r) throw new Error(r.rejected);
}
const hero = async (playthroughId: string, id: string) =>
  (await play.load(playthroughId)).state.heroes.find((h) => h.id === id)!;
/** The 60 s run out on an open round with no drafts: a fresh round, no DM call. */
async function timeUp(tableId: string) {
  const live = timers.filter((x) => x.live);
  clock = new Date(clock.getTime() + 60_000);
  live.at(-1)!.fn();
  await until(() => rounds.view(tableId)?.type === 'round' && timers.some((x) => x.live && !live.includes(x))); // prettier-ignore
}
const refused = (error: string) => ({ status: 409, response: expect.objectContaining({ error }) });

describe('chapter end and level-up', () => {
  it('the chapter end levels every hero (+2 max HP), then each seat makes its own choice once', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    const before = await hero(t.playthroughId, wren.heroId!);
    const { state } = await play.load(t.playthroughId);
    await apply(t.playthroughId, { type: 'complete_chapter', chapterId: state.chapterId });
    const leveled = await hero(t.playthroughId, wren.heroId!);
    expect(leveled).toMatchObject({ level: 2, hpMax: before.hpMax + 2, hp: before.hp + 2, levelUps: 1 }); // prettier-ignore

    // Wren picks +1 Strong; Ash one more use of a once-per-rest move.
    await actions.levelUp(wren, { choice: { kind: 'stat', stat: 'strong' } });
    expect((await hero(t.playthroughId, wren.heroId!)).stats.strong).toBe(before.stats.strong + 1);
    const rest = (await hero(t.playthroughId, ash.heroId!)).moves.find((m) => m.usage === 'per-rest')!; // prettier-ignore
    await actions.levelUp(ash, { choice: { kind: 'move', moveId: rest.id } });
    const ashAfter = await hero(t.playthroughId, ash.heroId!);
    expect(ashAfter.moves.find((m) => m.id === rest.id)!.max).toBe(2);
    expect(ashAfter.levelUps).toBe(0);

    // One choice per level: a second is refused; Pip's is still owed.
    await expect(actions.levelUp(wren, { choice: { kind: 'stat', stat: 'quick' } })).rejects.toMatchObject(refused('no_level_up')); // prettier-ignore
    expect((await hero(t.playthroughId, wren.heroId!)).stats.quick).toBe(before.stats.quick);
    expect((await hero(t.playthroughId, pip.heroId!)).levelUps).toBe(1);
  });

  it('only a once-per-rest move gets an extra use; the body names a stat or a move', async () => {
    const t = await playing();
    const [wren] = t.seats;
    const { state } = await play.load(t.playthroughId);
    await apply(t.playthroughId, { type: 'complete_chapter', chapterId: state.chapterId });
    const fight = (await hero(t.playthroughId, wren.heroId!)).moves.find((m) => m.usage === 'per-fight')!; // prettier-ignore
    await expect(actions.levelUp(wren, { choice: { kind: 'move', moveId: fight.id } })).rejects.toMatchObject(refused('not_a_rest_move')); // prettier-ignore
    await expect(actions.levelUp(wren, { choice: { kind: 'move', moveId: 'fireball' } })).rejects.toMatchObject(refused('unknown_move')); // prettier-ignore
    expect((await hero(t.playthroughId, wren.heroId!)).levelUps).toBe(1);

    expect(SeatLevelUp.safeParse({ choice: { kind: 'stat', stat: 'toString' } }).success).toBe(false); // prettier-ignore
    expect(SeatLevelUp.safeParse({ choice: { kind: 'stat', stat: 'quick' }, heroId: 'x' }).success).toBe(false); // prettier-ignore
    expect(SeatLevelUp.safeParse({ choice: { kind: 'move', moveId: '' } }).success).toBe(false);
  });

  it('off the hero’s turn in a fight it still counts; never while the DM writes', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    const { state } = await play.load(t.playthroughId);
    await apply(t.playthroughId, { type: 'complete_chapter', chapterId: state.chapterId });

    // A table with no round at all (its lobby, or before a device woke it) takes no choice either.
    await expect(actions.levelUp({ ...ash, tableId: crypto.randomUUID() }, { choice: { kind: 'stat', stat: 'quick' } })).rejects.toMatchObject(refused(NOT_IN_ROUND)); // prettier-ignore
    for (const s of [wren, ash, pip]) await rounds.act(s, { text: 'I look around', ready: true });
    expect(rounds.view(t.id)).toEqual({ type: 'writing' });
    await expect(actions.levelUp(ash, { choice: { kind: 'stat', stat: 'quick' } })).rejects.toMatchObject(refused(NOT_IN_ROUND)); // prettier-ignore
    await until(() => rounds.view(t.id)?.type === 'round');

    await apply(t.playthroughId, { type: 'move_party', locationId: 'cave' });
    await apply(t.playthroughId, { type: 'move_party', locationId: 'hill' });
    await apply(t.playthroughId, { type: 'start_combat', encounterId: 'e2' });
    await timeUp(t.id); // Wren's turn
    expect(rounds.view(t.id)).toMatchObject({
      mode: 'combat',
      heroes: { [ash.heroId!]: 'waiting' },
    });
    await actions.levelUp(ash, { choice: { kind: 'stat', stat: 'quick' } });
    expect((await hero(t.playthroughId, ash.heroId!)).levelUps).toBe(0);
  });

  it('a long rest gives back every use of a once-per-rest move, the level-up’s extra one too', async () => {
    const t = await playing();
    const [, ash] = t.seats;
    const { state } = await play.load(t.playthroughId);
    await apply(t.playthroughId, { type: 'complete_chapter', chapterId: state.chapterId });
    const rest = (await hero(t.playthroughId, ash.heroId!)).moves.find((m) => m.usage === 'per-rest')!; // prettier-ignore
    await actions.levelUp(ash, { choice: { kind: 'move', moveId: rest.id } });
    const use: Command = { type: 'use_move', heroId: ash.heroId!, moveId: rest.id, targetIds: [] };
    const check: Command = { type: 'request_check', heroIds: [ash.heroId!], stat: 'quick', difficulty: 'normal', reason: 'jump' }; // prettier-ignore
    await apply(t.playthroughId, check); // the pet's help is advantage on a check
    await apply(t.playthroughId, use);
    await apply(t.playthroughId, check);
    await apply(t.playthroughId, use);
    await apply(t.playthroughId, check);
    await expect(apply(t.playthroughId, use)).rejects.toThrow('no_uses_left'); // both uses spent
    await apply(t.playthroughId, { type: 'rest', kind: 'long' });
    expect((await hero(t.playthroughId, ash.heroId!)).moves.find((m) => m.id === rest.id)).toMatchObject({ used: 0, max: 2 }); // prettier-ignore
  });
});
