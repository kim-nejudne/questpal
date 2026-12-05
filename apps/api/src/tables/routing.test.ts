// Budget routing and the session clock (F68, spec §7.1, §7.12, §10.2): the family DM runs on Opus
// until family spend reaches $20, then on Sonnet until the $25 cap; generation stops with under $1
// left; the parent's time limit sends a wrap-up hint 5 minutes early and ends the session, as do
// 30 idle minutes. Real services on PGlite with the fake LLM and an injected clock and round timer.
import { fixedRng } from '@questpal/rules';
import { MODELS } from '@questpal/shared';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import {
  events,
  families,
  llmCalls,
  parentSettings,
  playthroughs,
  seats,
  spendLedger,
  tables,
  turns,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { LlmService, type LlmRequest } from '../llm/llm.service.js';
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
let llm: LlmService;
let rounds: RoundService;
let versionId: string;
let clock: Date;
let timers: { ms: number; fn: () => void; live: boolean }[];
/** What the DM was sent each call: the last user message holds this turn's hints. */
let dmPrompts: string[];

beforeAll(async () => {
  database = await testDatabase();
  clock = new Date('2027-03-10T12:00:00Z');
  const now = () => clock;
  const alerts = new AlertService({}, database.db, now);
  const spend = new SpendService(database.db, now, alerts);
  flagsService = new FlagsService(database.db, now, alerts);
  llm = new LlmService({ mode: 'fake', keys: {} }, spend, database.db, now, alerts, new OutageService(now, flagsService)); // prettier-ignore
  const call = llm.call.bind(llm);
  vi.spyOn(llm, 'call').mockImplementation((req: LlmRequest) => {
    if (req.purpose === 'dm') dmPrompts.push(String(req.messages.at(-1)!.content));
    return call(req);
  });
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
  versionId = await seedTestOneShot(database.db);
});
afterAll(() => database.close());
beforeEach(async () => {
  timers = [];
  dmPrompts = [];
  await database.db.delete(spendLedger);
  await flagsService.set('family_enabled', true);
});

let codes = 0;
/** A family table whose 2 heroes each have a seat; `limit` is the parent's setting (absent: no row). */
async function table(limit?: number | null) {
  const [family] = await database.db.insert(families).values({ name: 'Test' }).returning();
  if (limit !== undefined)
    await database.db
      .insert(parentSettings)
      .values({ familyId: family!.id, sessionLimitMin: limit });
  const playthroughId = await play.create({
    campaignVersionId: versionId,
    ageGroup: '9-10',
    familyId: family!.id,
    heroes: [
      { name: 'Wren', archetype: 'protector' },
      { name: 'Ash', archetype: 'sharpshooter' },
    ],
  });
  const { state } = await play.load(playthroughId);
  const [t] = await database.db
    .insert(tables)
    .values({
      playthroughId,
      code: `RT${'ABCDEFGHJKMNPQRSTUVWXYZ'[codes++]}Z`,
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
        expiresAt: new Date(clock.getTime() + 3 * 3_600_000),
      }) // prettier-ignore
      .returning();
    seated.push({ seatId: s!.id, tableId: t!.id, seatNo: i + 1, heroId: h.id });
  }
  await rounds.wake(t!.id);
  await until(isRound(t!.id));
  return { id: t!.id, playthroughId, seats: seated };
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500 && !(await check()); i++) await new Promise((r) => setImmediate(r));
  expect(await check()).toBe(true);
}
const isRound = (tableId: string) => () => rounds.view(tableId)?.type === 'round';
const minutes = (n: number) => (clock = new Date(clock.getTime() + n * 60_000));
const turnCount = async (playthroughId: string) =>
  (await database.db.select().from(turns).where(eq(turns.playthroughId, playthroughId))).length;
const status = async (tableId: string) =>
  (await database.db.select().from(tables).where(eq(tables.id, tableId)))[0]!.status;
const endedEvents = async (tableId: string) =>
  database.db
    .select()
    .from(events)
    .where(and(eq(events.tableId, tableId), eq(events.type, 'table_ended')));

/** Every seat sends words and Ready; waits for the DM's turn and the next round (or the end). */
async function playRound(t: Awaited<ReturnType<typeof table>>) {
  const before = await turnCount(t.playthroughId);
  for (const s of t.seats) await rounds.act(s, { text: 'I look around', ready: true });
  await until(async () => (await turnCount(t.playthroughId)) === before + 1);
  await until(() => rounds.view(t.id)?.type !== 'writing');
}
/** The open round's 60 s run out with no drafts. */
async function expire(t: Awaited<ReturnType<typeof table>>) {
  const live = timers.filter((x) => x.live).at(-1)!;
  live.fn();
  await until(() => timers.at(-1) !== live || rounds.view(t.id) === null);
}
const seedFamilySpend = (amountUsd: number) =>
  database.db.insert(spendLedger).values({ category: 'family', amountUsd, status: 'settled', model: MODELS.opus, purpose: 'dm', createdAt: clock }); // prettier-ignore
const dmModels = async (playthroughId: string) =>
  (
    await database.db
      .select({ model: llmCalls.model })
      .from(llmCalls)
      .innerJoin(turns, eq(turns.id, llmCalls.turnId))
      .where(and(eq(turns.playthroughId, playthroughId), eq(llmCalls.purpose, 'dm')))
      .orderBy(asc(llmCalls.createdAt))
  ).map((r) => r.model);

describe('budget routing', () => {
  it('the family DM runs on Opus below $20 of family spend, on Sonnet from $20, and stops at $25', async () => {
    await seedFamilySpend(19);
    const t = await table(null); // the opening scene
    expect(await dmModels(t.playthroughId)).toEqual([MODELS.opus]);

    await seedFamilySpend(1); // $20 reached
    await playRound(t);
    expect(await dmModels(t.playthroughId)).toEqual([MODELS.opus, MODELS.sonnet]);

    await seedFamilySpend(25 - (await familySpent())); // the $25 cap reached
    for (const s of t.seats) await rounds.act(s, { text: 'I look around', ready: true });
    await until(isRound(t.id));
    expect(await turnCount(t.playthroughId)).toBe(2); // no DM turn at the cap
    const capped = await llm.call({ category: 'family', purpose: 'dm', model: MODELS.opus, promptHash: 'h', system: [{ text: 'DM' }], messages: [{ role: 'user', content: 'hi' }] }); // prettier-ignore
    expect(capped).toEqual({ ok: false, reason: 'capped', cap: 'lifetime' });
  });

  it('generation is refused with under $1 of family budget left, and runs with more', async () => {
    const generation = { category: 'family', purpose: 'generation', model: MODELS.opus, scenario: 'dm', promptHash: 'h', system: [{ text: 'Write a campaign' }], messages: [{ role: 'user', content: 'go' }] } satisfies LlmRequest; // prettier-ignore
    await seedFamilySpend(23.5);
    expect(await llm.call(generation)).toMatchObject({ ok: true, model: MODELS.opus });
    await seedFamilySpend(24.01 - (await familySpent()));
    expect(await llm.call(generation)).toEqual({ ok: false, reason: 'capped', cap: 'generation_floor' }); // prettier-ignore
  });
});

async function familySpent() {
  const rows = await database.db
    .select()
    .from(spendLedger)
    .where(eq(spendLedger.category, 'family'));
  return rows.reduce((sum, r) => sum + r.amountUsd, 0);
}

describe('session time limit', () => {
  it('the DM hears "5 minutes left" from 5 minutes before the parent’s limit, and the session ends at it', async () => {
    const t = await table(20);
    minutes(14);
    await playRound(t);
    expect(dmPrompts.at(-1)).not.toMatch(/Time hint/);

    minutes(1); // 15 of 20 minutes
    await playRound(t);
    expect(dmPrompts.at(-1)).toMatch(/Time hint: 5 minutes left\./);
    expect(rounds.view(t.id)?.type).toBe('round');

    minutes(5); // the limit: this turn closes the session
    await playRound(t);
    expect(dmPrompts.at(-1)).toMatch(/Time hint: time is up for today\./);
    expect(rounds.view(t.id)).toBeNull();
    expect(await status(t.id)).toBe('ended');
    expect(await endedEvents(t.id)).toHaveLength(1);
    await expect(rounds.act(t.seats[0]!, { text: 'one more', ready: true })).rejects.toMatchObject({ status: 409 }); // prettier-ignore
  });

  it('with no settings the limit is the default 45 minutes, and an empty round past it ends the session', async () => {
    const t = await table();
    minutes(30);
    await rounds.act(t.seats[0]!, { text: '', ready: false }); // someone is still here
    minutes(14);
    await expire(t);
    expect(rounds.view(t.id)?.type).toBe('round');
    minutes(1);
    await expire(t);
    expect(rounds.view(t.id)).toBeNull();
    expect(await status(t.id)).toBe('ended');
    expect(await endedEvents(t.id)).toHaveLength(1);
  });

  it('a session stays open past 45 minutes when the parent turned the limit off', async () => {
    const t = await table(null);
    minutes(50);
    await playRound(t);
    expect(dmPrompts.at(-1)).not.toMatch(/Time hint/);
    expect(rounds.view(t.id)?.type).toBe('round');
    expect(await status(t.id)).toBe('playing');
  });

  it('30 minutes with no one acting ends the session; acting keeps it going', async () => {
    const t = await table(null);
    minutes(20);
    await rounds.act(t.seats[0]!, { text: '', ready: false }); // a kid starts typing
    minutes(29);
    await expire(t);
    expect(rounds.view(t.id)?.type).toBe('round');
    minutes(1); // 30 minutes since the last action
    await expire(t);
    expect(rounds.view(t.id)).toBeNull();
    expect(await status(t.id)).toBe('ended');
    expect(await endedEvents(t.id)).toHaveLength(1);
  });

  it('each family’s table follows its own limit, and a limit lowered mid-session counts at the next round', async () => {
    const short = await table(20);
    const off = await table(null);
    minutes(21);
    await rounds.act(off.seats[0]!, { text: '', ready: false });
    // Both tables' 60 s run out (the timers don't say whose they are).
    for (const x of timers.filter((x) => x.live)) x.fn();
    await until(async () => (await status(short.id)) === 'ended');
    await until(isRound(off.id));
    expect(timers.filter((x) => x.live)).toHaveLength(1); // only the unlimited table goes on

    const [p] = await database.db.select({ familyId: playthroughs.familyId }).from(playthroughs).where(eq(playthroughs.id, off.playthroughId)); // prettier-ignore
    await database.db.update(parentSettings).set({ sessionLimitMin: 20 }).where(eq(parentSettings.familyId, p!.familyId!)); // prettier-ignore
    await expire(off);
    expect(await status(off.id)).toBe('ended');
  });

  it('a table paused for a worry is never ended by time or idleness; resuming past the limit ends it once', async () => {
    const t = await table(20);
    for (const s of t.seats) await rounds.act(s, { text: 'my dad yells at me fake:classifier=classifier-worry', ready: true }); // prettier-ignore
    await until(() => rounds.view(t.id)?.type === 'paused');
    minutes(40); // past the limit and 30 idle minutes
    await rounds.wake(t.id);
    expect(rounds.view(t.id)).toEqual({ type: 'paused' });
    expect(await status(t.id)).not.toBe('ended');

    await rounds.resume(t.id);
    expect(rounds.view(t.id)).toBeNull();
    expect(await status(t.id)).toBe('ended');
    expect(await endedEvents(t.id)).toHaveLength(1);
  });

  it('a later wake of an ended table starts nothing', async () => {
    const t = await table(20);
    minutes(21);
    await expire(t);
    expect(await status(t.id)).toBe('ended');
    await rounds.wake(t.id);
    expect(rounds.view(t.id)).toBeNull();
    expect(await endedEvents(t.id)).toHaveLength(1);
  });
});
