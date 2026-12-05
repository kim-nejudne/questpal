// A seat's device actions (F63, spec §4.6 Roll requests and Device actions): the 🎲 or the number
// rolled on real dice, the token, the potion and Shield Up, straight to the engine and only when the
// round allows. Real services on PGlite with the fake LLM, as in combat-turns.test.ts.
import { fixedRng, type Command, type Rng } from '@questpal/rules';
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
import { seedTestOneShot } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { SpendService } from '../spend/spend.service.js';
import { TurnGate } from '../turns/turn-gate.js';
import { TurnService } from '../turns/turn.service.js';
import { NOT_YOUR_TURN, RoundService } from './rounds.js';
import { SessionRecaps } from './session-recap.js';
import { NOT_IN_ROUND, REAL_DICE_OFF, REAL_DICE_ON, SeatActions } from './seat-actions.js';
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
  versionId = await seedTestOneShot(database.db);
});
afterAll(() => database.close());
beforeEach(async () => {
  timers = [];
  face = 5;
  await flagsService.set('family_enabled', true);
});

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
      code: `ACT${'DEFGHJKMNPQRSTUVWXYZ'[codes++]}`,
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

describe('device actions', () => {
  it('a potion only on the hero’s own turn; in a fight it ends that turn and the round moves on', async () => {
    const t = await playing();
    const [wren, ash] = t.seats;
    await apply(t.playthroughId, { type: 'move_party', locationId: 'cave' });
    await apply(t.playthroughId, { type: 'start_combat', encounterId: 'e1' });
    await apply(t.playthroughId, { type: 'apply_damage', targetId: wren.heroId!, amount: 3, source: 'trap' }); // prettier-ignore
    await timeUp(t.id); // the fight's first round: Wren's turn
    expect(rounds.view(t.id)).toMatchObject({ mode: 'combat', heroes: { [wren.heroId!]: 'thinking', [ash.heroId!]: 'waiting' } }); // prettier-ignore

    await expect(actions.device(ash, { action: 'potion' })).rejects.toMatchObject(refused(NOT_YOUR_TURN)); // prettier-ignore
    expect((await hero(t.playthroughId, ash.heroId!)).items).toContain('potion');

    // Shield Up is Wren's move and doesn't end the turn; Ash has no such move.
    await actions.device(wren, { action: 'shield' });
    expect((await play.load(t.playthroughId)).state.combat!.shieldUp).toEqual([wren.heroId]);

    await actions.device(wren, { action: 'potion' });
    const after = await hero(t.playthroughId, wren.heroId!);
    expect(after.items).not.toContain('potion');
    expect(after.hp).toBeGreaterThan(after.hpMax - 3); // healed by the server's dice
    // Drinking was Wren's turn: the round now asks Ash.
    expect(rounds.view(t.id)).toMatchObject({ mode: 'combat', heroes: { [wren.heroId!]: 'waiting', [ash.heroId!]: 'thinking' } }); // prettier-ignore
    await expect(actions.device(wren, { action: 'potion' })).rejects.toMatchObject(refused(NOT_YOUR_TURN)); // prettier-ignore
    await expect(actions.device(ash, { action: 'shield' })).rejects.toMatchObject(refused('unknown_move')); // prettier-ignore
  });

  it('a token gives advantage on the DM’s check; the 🎲 rolls two dice and resolves it', async () => {
    const t = await playing();
    const [, ash] = t.seats;
    await apply(t.playthroughId, { type: 'request_check', heroIds: [ash.heroId!], stat: 'quick', difficulty: 'normal', reason: 'jump' }); // prettier-ignore
    await apply(t.playthroughId, { type: 'award_token', heroId: ash.heroId!, reason: 'clever' });
    await actions.device(ash, { action: 'token' });
    expect((await hero(t.playthroughId, ash.heroId!)).tokens).toBe(0);
    face = 12;
    const r = await actions.roll(ash, {});
    expect(r.dice).toEqual([12, 12]);
    expect(r.check).toMatchObject({ stat: 'quick', bonus: 3, total: 15 });
    // One roll per check.
    await expect(actions.roll(ash, {})).rejects.toMatchObject(refused('no_check_pending'));
  });

  it('real dice: the kid’s number is used, required when the setting is on and refused when off', async () => {
    const t = await playing();
    const [, ash, pip] = t.seats;
    await apply(t.playthroughId, { type: 'request_check', heroIds: [ash.heroId!, pip.heroId!], stat: 'clever', difficulty: 'normal', reason: 'riddle' }); // prettier-ignore
    await expect(actions.roll(pip, {})).rejects.toMatchObject(refused(REAL_DICE_ON));
    await expect(actions.roll(ash, { d20: 20 })).rejects.toMatchObject(refused(REAL_DICE_OFF));

    const r = await actions.roll(pip, { d20: 17 });
    expect(r).toMatchObject({ dice: [17], d20: 17, check: { stat: 'clever', bonus: 2, total: 19, success: true } }); // prettier-ignore
    // Ash's 🎲 is the server's.
    expect((await actions.roll(ash, {})).d20).toBe(5);
  });

  it('nothing for a knocked-out hero, who is out of the round', async () => {
    const t = await playing();
    const [wren] = t.seats;
    await apply(t.playthroughId, { type: 'request_check', heroIds: [wren.heroId!], stat: 'strong', difficulty: 'normal', reason: 'lift' }); // prettier-ignore
    for (let hp = 12; hp > 0; hp -= 3) await apply(t.playthroughId, { type: 'apply_damage', targetId: wren.heroId!, amount: 3, source: 'trap' }); // prettier-ignore
    await timeUp(t.id); // a fresh round without the knocked-out Wren
    await expect(actions.roll(wren, {})).rejects.toMatchObject(refused(NOT_IN_ROUND));
    await expect(actions.device(wren, { action: 'potion' })).rejects.toMatchObject(refused(NOT_YOUR_TURN)); // prettier-ignore
  });

  it('nothing while the DM writes the round', async () => {
    const t = await playing();
    const [wren, ash, pip] = t.seats;
    await apply(t.playthroughId, { type: 'request_check', heroIds: [wren.heroId!], stat: 'strong', difficulty: 'normal', reason: 'lift' }); // prettier-ignore
    for (const s of [wren, ash, pip]) await rounds.act(s, { text: 'I look around', ready: true });
    expect(rounds.view(t.id)).toEqual({ type: 'writing' });
    await expect(actions.roll(wren, {})).rejects.toMatchObject(refused(NOT_IN_ROUND));
    await expect(actions.device(wren, { action: 'potion' })).rejects.toMatchObject(refused(NOT_YOUR_TURN)); // prettier-ignore
    await until(() => rounds.view(t.id)?.type === 'round');
  });
});
