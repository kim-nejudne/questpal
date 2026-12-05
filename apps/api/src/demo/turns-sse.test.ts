import type { NestExpressApplication } from '@nestjs/platform-express';
import { fixedRng } from '@questpal/rules';
import {
  AGE_GROUPS,
  SNACK_BREAK,
  type DemoEndView,
  type DemoRollResult,
  type DemoSessionView,
  type TurnStreamEvent,
} from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { guestSessions, playthroughs, spendLedger, turns } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { LlmService } from '../llm/llm.service.js';
import { PlayRepository } from '../play/play.repository.js';
import { TurnGate } from '../turns/turn-gate.js';
import { CLOSING_SCENE } from '../guardrails/redirects.js';
import { DemoService } from './demo.service.js';
import { NO_DEMO_LIMITS } from './limits.js';

let database: Database;
let app: NestExpressApplication;
let base: string;

beforeAll(async () => {
  database = await testDatabase();
  app = await createApp(database, { logger: false, demo: { limits: NO_DEMO_LIMITS } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(() => app.close());
beforeEach(async () => {
  vi.restoreAllMocks();
  await app.get(FlagsService).set('demo_enabled', true);
});

/** A fresh session: its cookie, guest id, playthrough id and view. */
async function start() {
  const res = await fetch(`${base}/api/demo/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      oneShotId: 'test-oneshot',
      archetype: 'protector',
      ageGroup: '9-10',
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
    }),
  });
  expect(res.status).toBe(201);
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  const plays = res.headers
    .getSetCookie()
    .find((c) => c.startsWith('qp_plays='))!
    .split(';')[0]!;
  const guestId = decodeURIComponent(cookie.split('=')[1]!).split('.')[0]!;
  const [p] = await database.db
    .select({ id: playthroughs.id })
    .from(playthroughs)
    .where(eq(playthroughs.guestSessionId, guestId));
  return { cookie, plays, guestId, pid: p!.id, view: (await res.json()) as DemoSessionView };
}

const post = (path: string, cookie: string, body: unknown = {}) =>
  fetch(`${base}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });

/** Plays a turn and parses its SSE stream. */
async function turn(cookie: string, body: unknown = {}) {
  const res = await post('/turns', cookie, body);
  const raw = await res.text();
  if (res.status !== 200) return { res, raw, ids: [], events: [] as TurnStreamEvent[] };
  const frames = raw.split('\n\n').filter((f) => f.startsWith('id:'));
  const ids = frames.map((f) => Number(/^id: (\d+)$/m.exec(f)![1]));
  const events = frames.map((f) => JSON.parse(/^data: (.*)$/m.exec(f)![1]!) as TurnStreamEvent);
  return { res, raw, ids, events };
}

const view = async (cookie: string) =>
  (await (await fetch(`${base}/api/demo/session`, { headers: { cookie } })).json()) as DemoSessionView; // prettier-ignore

/** Stores `n` past turns so a test can start near the cap without playing them. */
async function seedTurns(pid: string, guestId: string, n: number) {
  for (let i = 0; i < n; i++)
    await app.get(PlayRepository).insertTurn({
      playthroughId: pid,
      roundNo: i + 1,
      mode: 'party',
      actions: [],
      narration: `Scene ${i + 1}.`,
      choices: [{ text: 'Go on', icon: 'run' }],
    });
  await database.db.update(guestSessions).set({ turnsUsed: n }).where(eq(guestSessions.id, guestId)); // prettier-ignore
}

describe('POST /api/turns', () => {
  it('streams narration → tool_event → state → trace → done live, as SSE with ids', async () => {
    const { cookie } = await start();
    const { res, ids, events } = await turn(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(ids).toEqual(events.map((_, i) => i + 1));

    const types = events.map((e) => e.type);
    const first = (t: string) => types.indexOf(t as TurnStreamEvent['type']);
    expect(first('narration')).toBe(0);
    expect(types.filter((t) => t === 'narration').length).toBeGreaterThan(1); // chunks, live
    expect(first('narration')).toBeLessThan(first('tool_event'));
    expect(first('tool_event')).toBeLessThan(first('state'));
    expect(first('state')).toBeLessThan(first('trace'));
    expect(types.at(-1)).toBe('done');
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'tool_event', tool: 'award_token' }),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      choices: [{ text: 'Follow the path' }, { text: 'Look under the stone' }],
    });
    expect(events.at(-1)).not.toHaveProperty('ended');
  });

  it('takes a suggestion by index or ≤280 characters; 281 is a 400; after the opening an action is required', async () => {
    const { cookie, pid, view: v } = await start();
    await turn(cookie);
    expect((await turn(cookie, { text: 'x'.repeat(281) })).res.status).toBe(400);
    expect((await turn(cookie, { choice: 1, text: 'both' })).res.status).toBe(400);
    expect((await turn(cookie, { foo: 1 })).res.status).toBe(400);
    const none = await turn(cookie, {});
    expect(none.res.status).toBe(400);
    expect(JSON.parse(none.raw)).toEqual({ error: 'action_required' });
    expect((await turn(cookie, { choice: 2 })).res.status).toBe(400); // only 2 choices

    expect((await turn(cookie, { choice: 1 })).res.status).toBe(200);
    expect((await turn(cookie, { text: 'y'.repeat(280) })).res.status).toBe(200);
    const rows = await database.db
      .select({ actions: turns.actions })
      .from(turns)
      .where(eq(turns.playthroughId, pid))
      .orderBy(turns.createdAt);
    expect(rows.map((r) => r.actions)).toEqual([
      [],
      [{ heroId: v.heroId, text: 'Look under the stone' }],
      [{ heroId: v.heroId, text: 'y'.repeat(280) }],
    ]);
  });

  it('the 20-turn cap: the 20th turn is a closing scene, then the adventure is over', async () => {
    const { cookie, guestId, pid } = await start();
    await seedTurns(pid, guestId, 19);
    const llm = vi.spyOn(app.get(LlmService), 'call');
    const { res, events } = await turn(cookie, { choice: 0 });
    expect(res.status).toBe(200);
    // One DM call (the rolling summary may fold after it), offered only end_turn, told to close.
    const dm = llm.mock.calls.map((c) => c[0]).filter((r) => r.purpose === 'dm');
    expect(dm).toHaveLength(1);
    const req = dm[0]!;
    expect(req.tools!.map((t) => t.name)).toEqual(['end_turn']);
    expect(JSON.stringify(req.messages.at(-1))).toContain('Final turn');
    expect(events.filter((e) => e.type === 'narration').map((e) => e.text).join('')).toContain('The End'); // prettier-ignore
    // The scenario's stray choice and check are dropped: nothing is left to roll for.
    expect(events.at(-1)).toMatchObject({ type: 'done', choices: [], ended: true });
    expect((await app.get(PlayRepository).load(pid)).state.pendingChecks).toEqual({});

    const [g] = await database.db.select().from(guestSessions).where(eq(guestSessions.id, guestId));
    expect(g).toMatchObject({ status: 'ended', turnsUsed: 20 });
    expect(await view(cookie)).toMatchObject({ ended: true });
    const again = await turn(cookie, { text: 'More!' });
    expect(again.res.status).toBe(409);
    expect(JSON.parse(again.raw)).toEqual({ error: 'adventure_over' });
    expect((await post('/demo/roll', cookie)).status).toBe(409);

    // A closing turn stored but never marked (a restart in between) still ends the session.
    const other = await start();
    await seedTurns(other.pid, other.guestId, 20);
    const after = await turn(other.cookie, { choice: 0 });
    expect(after.res.status).toBe(409);
    expect(JSON.parse(after.raw)).toEqual({ error: 'adventure_over' });
  });

  it('the $0.30 cap: within the closing reserve the next turn closes; past the cap the fixed closing scene stands in', async () => {
    const spent = (guestId: string, amountUsd: number) =>
      database.db.insert(spendLedger).values({
        category: 'demo',
        amountUsd,
        status: 'settled',
        model: 'claude-sonnet-5-5',
        purpose: 'dm',
        sessionId: guestId,
        createdAt: new Date(),
      });

    const a = await start();
    await turn(a.cookie);
    await spent(a.guestId, 0.26);
    const closing = await turn(a.cookie, { text: 'Onward' });
    expect(closing.events.at(-1)).toMatchObject({ type: 'done', choices: [], ended: true });

    const b = await start();
    await turn(b.cookie);
    await spent(b.guestId, 0.3);
    const fixed = await turn(b.cookie, { text: 'Onward' });
    expect(fixed.res.status).toBe(200);
    expect(fixed.events).toContainEqual({ type: 'narration', text: CLOSING_SCENE });
    expect(fixed.events.at(-1)).toMatchObject({ type: 'done', choices: [], ended: true });
    const restored = await view(b.cookie);
    expect(restored).toMatchObject({ ended: true });
    expect(restored.transcript.at(-1)!.narration).toBe(CLOSING_SCENE);
  });

  it('a turn in flight answers 409 to a second tab, which reads turnInFlight', async () => {
    const { cookie, pid } = await start();
    const gate = app.get(TurnGate);
    expect(gate.enter(pid)).toBe(true);
    try {
      const second = await turn(cookie);
      expect(second.res.status).toBe(409);
      expect(JSON.parse(second.raw)).toEqual({ error: 'turn_in_flight' });
      expect((await post('/demo/roll', cookie)).status).toBe(409);
      expect(await view(cookie)).toMatchObject({ turnInFlight: true });
    } finally {
      gate.leave(pid);
    }
    expect((await turn(cookie)).res.status).toBe(200);
  });

  it('a turn cut off by a restart answers "The DM needs a snack break" once; Retry then plays', async () => {
    const { cookie, guestId, pid } = await start();
    await turn(cookie);
    // A restart mid-turn: turns_used is one ahead of the stored turns and no gate is held.
    await database.db.update(guestSessions).set({ turnsUsed: 2 }).where(eq(guestSessions.id, guestId)); // prettier-ignore
    const cut = await turn(cookie, { text: 'Hello?' });
    expect(cut.res.status).toBe(503);
    expect(JSON.parse(cut.raw)).toEqual({ error: 'snack_break', message: SNACK_BREAK });
    expect(app.get(TurnGate).busy(pid)).toBe(false);
    const retry = await turn(cookie, { text: 'Hello?' });
    expect(retry.res.status).toBe(200);
    expect(retry.events.at(-1)).toMatchObject({ type: 'done' });
  });

  it('a model error before anything streamed is a snack break, and the turn is not counted', async () => {
    const { cookie, guestId } = await start();
    vi.spyOn(app.get(LlmService), 'call').mockResolvedValueOnce({
      ok: false,
      reason: 'error',
      id: 'x',
      error: 'overloaded',
    });
    const res = await turn(cookie);
    expect(res.res.status).toBe(503);
    expect(JSON.parse(res.raw)).toEqual({ error: 'snack_break', message: SNACK_BREAK });
    const [g] = await database.db.select().from(guestSessions).where(eq(guestSessions.id, guestId));
    expect(g!.turnsUsed).toBe(0);
    expect((await turn(cookie)).res.status).toBe(200);
  });

  it('paused (flag off) is 503 {paused: true}; no cookie or a forged one is 404', async () => {
    const { cookie } = await start();
    await app.get(FlagsService).set('demo_enabled', false);
    const paused = await turn(cookie);
    expect(paused.res.status).toBe(503);
    expect(JSON.parse(paused.raw)).toEqual({ paused: true });
    expect((await post('/demo/roll', cookie)).status).toBe(503);
    await app.get(FlagsService).set('demo_enabled', true);
    expect((await turn('')).res.status).toBe(404);
    expect((await turn(cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).res.status).toBe(404);
    expect((await post('/demo/roll', '')).status).toBe(404);
  });
});

describe('GET /api/demo/end', () => {
  const end = (cookie?: string) =>
    fetch(`${base}/api/demo/end`, { headers: cookie ? { cookie } : {} });

  it('an ended session: the recap and its turns, tool calls, rejections and cost; a running one is 409', async () => {
    const s = await start();
    const calls = vi.spyOn(app.get(LlmService), 'call');
    const opening = await turn(s.cookie);
    expect((await end(s.cookie)).status).toBe(409);
    expect(await (await end(s.cookie)).json()).toEqual({ error: 'not_ended' });

    await database.db.insert(spendLedger).values({
      category: 'demo',
      amountUsd: 0.26,
      status: 'settled',
      model: 'claude-sonnet-5-5',
      purpose: 'dm',
      sessionId: s.guestId,
      createdAt: new Date(),
    });
    const closing = await turn(s.cookie, { text: 'Onward' });
    expect(closing.events.at(-1)).toMatchObject({ type: 'done', ended: true });

    // What the 🔧 traces of both turns showed is what the end card counts.
    const traces = [...opening.events, ...closing.events].flatMap((e) => (e.type === 'trace' ? [e] : [])); // prettier-ignore
    const tools = traces.flatMap((t) => t.tools);
    expect(tools.length).toBeGreaterThan(0);
    const res = await end(`${s.cookie}; ${s.plays}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DemoEndView;
    expect(body).toMatchObject({
      title: 'Test Trail',
      stats: { turns: 2, toolCalls: tools.length, rejections: tools.filter((t) => !t.ok).length },
      playsLeft: 2,
    });
    // The cost covers every purpose: the closing turn's input classifier call (F33) and each turn's
    // output check (F34) too.
    const helpers = calls.mock.calls.map(([r], i) => (['classifier', 'output-check'].includes(r.purpose) ? calls.mock.results[i]!.value : null)); // prettier-ignore
    const results = await Promise.all(helpers);
    const checked = results.reduce((sum, r) => sum + (r?.ok ? r.costUsd : 0), 0);
    expect(results.filter(Boolean)).toHaveLength(3); // the classifier, and two output checks
    const cost = 0.26 + checked + traces.reduce((sum, t) => sum + t.costUsd, 0);
    expect(body.stats.costUsd).toBeCloseTo(cost, 6);
    expect(body.recap).toMatch(/^Knight and Wizard played Test Trail until the story paused in /);
    // Without the plays cookie this visitor has started none today, as far as the server knows.
    expect(((await (await end(s.cookie)).json()) as DemoEndView).playsLeft).toBe(3);
  });

  it('no cookie or a forged one is 404; paused is 503', async () => {
    expect((await end()).status).toBe(404);
    expect((await end('qp_guest=00000000-0000-0000-0000-000000000000.forged')).status).toBe(404);
    await app.get(FlagsService).set('demo_enabled', false);
    expect((await end()).status).toBe(503);
  });
});

describe('POST /api/demo/roll', () => {
  it('resolves a requested check server-side, returns rollId and the engine numbers, and tells the DM next turn', async () => {
    const { cookie, pid, view: v } = await start();
    await turn(cookie);
    const play = app.get(PlayRepository);
    await play.apply(
      pid,
      { type: 'request_check', heroIds: [v.heroId], stat: 'quick', difficulty: 'normal', reason: 'Jump the gap' }, // prettier-ignore
      fixedRng(),
    );
    expect((await view(cookie)).state.checks[v.heroId]).toMatchObject({ rolled: false });

    const res = await post('/demo/roll', cookie);
    expect(res.status).toBe(200);
    const roll = (await res.json()) as DemoRollResult;
    expect(roll.rollId).toMatch(/^r\d+$/);
    const { state } = await play.load(pid);
    const d20 = state.rolls[roll.rollId]!.d20;
    const quick = state.heroes.find((h) => h.id === v.heroId)!.stats.quick;
    const target = AGE_GROUPS['9-10'].difficulty.normal;
    expect(roll).toMatchObject({ dice: [d20], d20 });
    expect(roll.check).toEqual({
      stat: 'quick',
      bonus: quick,
      total: d20 + quick,
      target, // only now, after the roll
      success: d20 + quick >= target,
      natural: d20 === 20 ? 'amazing' : d20 === 1 ? 'silly' : null,
    });
    expect(JSON.stringify(roll)).not.toContain('Jump the gap'); // the DM's reason
    expect(state.pendingChecks[v.heroId]).toBeUndefined();
    expect((await view(cookie)).state.checks[v.heroId]).toBeUndefined();

    // A double tap: one roll at most (the other is refused while the first holds the gate).
    await play.apply(pid, { type: 'request_check', heroIds: [v.heroId], stat: 'quick', difficulty: 'normal', reason: 'Again' }, fixedRng()); // prettier-ignore
    const taps = await Promise.all([post('/demo/roll', cookie), post('/demo/roll', cookie)]);
    expect(taps.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(Object.keys((await play.load(pid)).state.rolls)).toHaveLength(2);

    // Nothing left to roll for.
    const again = await post('/demo/roll', cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'no_check_pending' });
    // Unknown keys are refused.
    expect((await post('/demo/roll', cookie, { heroId: v.companionId })).status).toBe(400);

    // The DM's next turn sees the roll and its result.
    const llm = vi.spyOn(app.get(LlmService), 'call');
    await turn(cookie, { text: 'Did I make it?' });
    // The first DM call (the input classifier runs before it, F33).
    const dmCall = () => llm.mock.calls.find(([r]) => r.purpose === 'dm')![0];
    const now = JSON.stringify(dmCall().messages.at(-1));
    expect(now).toContain('device_actions');
    expect(now).toContain(roll.rollId);
    expect(now).toContain('check_resolved');
    // …and only once: the turn after does not repeat it.
    llm.mockClear();
    await turn(cookie, { text: 'Next' });
    expect(JSON.stringify(dmCall().messages.at(-1))).not.toContain('device_actions');
  });

  it('a Hero Token rerolls the last failed check once, with the server dice', async () => {
    const { cookie, pid, view: v } = await start();
    await turn(cookie); // the opening scene awards a Hero Token
    const play = app.get(PlayRepository);
    // Nothing failed yet: no reroll.
    expect(await (await post('/demo/roll', cookie, { reroll: true })).json()).toMatchObject({ error: 'nothing_to_reroll' }); // prettier-ignore
    await play.apply(pid, { type: 'request_check', heroIds: [v.heroId], stat: 'quick', difficulty: 'hard', reason: 'Leap' }, fixedRng()); // prettier-ignore
    // A waiting check is rolled with the 🎲 button, never a token.
    expect((await post('/demo/roll', cookie, { reroll: true })).status).toBe(409);
    const r = await play.apply(pid, { type: 'roll', heroId: v.heroId }, fixedRng(1));
    const rollId = 'rejected' in r ? '' : r.events.find((e) => e.type === 'rolled')!.rollId;
    await play.apply(pid, { type: 'resolve_check', heroId: v.heroId, rollId }, fixedRng());
    const before = await view(cookie);
    expect(before.state.canReroll).toEqual([v.heroId]);
    const tokens = before.state.heroes.find((h) => h.id === v.heroId)!.tokens;
    expect(tokens).toBe(1);

    const res = await post('/demo/roll', cookie, { reroll: true });
    expect(res.status).toBe(200);
    const roll = (await res.json()) as DemoRollResult;
    expect(roll.rollId).not.toBe(rollId);
    const quick = before.state.heroes.find((h) => h.id === v.heroId)!.stats.quick;
    const target = AGE_GROUPS['9-10'].difficulty.hard;
    expect(roll.check).toMatchObject({ stat: 'quick', bonus: quick, total: roll.d20 + quick, target, success: roll.d20 + quick >= target }); // prettier-ignore
    const after = await view(cookie);
    expect(after.state.heroes.find((h) => h.id === v.heroId)!.tokens).toBe(0);
    // No token left (or nothing failed): a second reroll is refused and spends nothing.
    expect((await post('/demo/roll', cookie, { reroll: true })).status).toBe(409);
    expect((await post('/demo/roll', cookie, { reroll: false })).status).toBe(400);
  });

  it('a token reroll never lands on an unused attack roll: refused, nothing spent', async () => {
    const { cookie, pid, view: v } = await start();
    await turn(cookie);
    const play = app.get(PlayRepository);
    await play.apply(pid, { type: 'request_check', heroIds: [v.heroId], stat: 'quick', difficulty: 'hard', reason: 'Leap' }, fixedRng()); // prettier-ignore
    const r = await play.apply(pid, { type: 'roll', heroId: v.heroId }, fixedRng(1));
    const rollId = 'rejected' in r ? '' : r.events.find((e) => e.type === 'rolled')!.rollId;
    await play.apply(pid, { type: 'resolve_check', heroId: v.heroId, rollId }, fixedRng());
    await play.apply(pid, { type: 'start_combat', encounterId: 'e1' }, fixedRng(1, 1, 1, 1, 1, 1, 1, 1)); // prettier-ignore
    const { state } = await play.load(pid);
    expect(state.combat!.order[state.combat!.turn]).toBe(v.heroId);
    await play.apply(pid, { type: 'roll', heroId: v.heroId }, fixedRng(7)); // the attack roll, unused
    const res = await post('/demo/roll', cookie, { reroll: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'nothing_to_reroll' });
    expect((await view(cookie)).state.heroes.find((h) => h.id === v.heroId)!.tokens).toBe(1);
  });
});

describe('GET /api/demo/status (the paused page, §9.5)', () => {
  const status = async () => {
    const res = await fetch(`${base}/api/demo/status`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    return res.json();
  };
  const spend = (amountUsd: number, createdAt: Date) =>
    database.db.insert(spendLedger).values({ category: 'demo', amountUsd, status: 'settled', model: 'claude-sonnet-5-5', purpose: 'dm', createdAt }); // prettier-ignore

  it('answers while paused: open, soon (switched off), tomorrow (daily cap), next month (monthly cap)', async () => {
    expect(await status()).toEqual({ open: true });
    await app.get(FlagsService).set('demo_enabled', false);
    expect((await fetch(`${base}/api/demo/one-shots`)).status).toBe(503);
    expect(await status()).toEqual({ open: false, returns: 'soon' });
    await app.get(FlagsService).set('demo_enabled', true);
    try {
      await spend(1.5, new Date());
      expect(await status()).toEqual({ open: false, returns: 'tomorrow' });
      const now = new Date();
      await spend(6, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
      expect(await status()).toEqual({ open: false, returns: 'next_month' });
    } finally {
      await database.db.delete(spendLedger);
    }
  });
});

describe('replay export (/admin, §9.5)', () => {
  it('lists and exports a finished session with its transcript keyed to its trace; not a running one or one with a strike', async () => {
    const demo = app.get(DemoService);
    const s = await start();
    await turn(s.cookie);
    expect(await demo.exportSession(s.guestId)).toBeNull(); // still running
    expect((await demo.finished()).map((r) => r.id)).not.toContain(s.guestId);

    await database.db.update(guestSessions).set({ status: 'ended' }).where(eq(guestSessions.id, s.guestId)); // prettier-ignore
    expect((await demo.finished()).find((r) => r.id === s.guestId)).toMatchObject({
      oneShotId: 'test-oneshot',
      turns: 1,
    });
    const out = (await demo.exportSession(s.guestId))!;
    expect(out.view.ended).toBe(true);
    expect(out.view.transcript.map((t) => t.turnId)).toEqual(out.trace.turns.map((t) => t.turnId));
    expect(JSON.stringify(out)).not.toMatch(/dmOnly/);

    await database.db.update(guestSessions).set({ strikes: 1 }).where(eq(guestSessions.id, s.guestId)); // prettier-ignore
    expect(await demo.exportSession(s.guestId)).toBeNull();
    expect((await demo.finished()).map((r) => r.id)).not.toContain(s.guestId);
  });

  it('is admin-only: 401 without a session', async () => {
    expect((await fetch(`${base}/api/admin/demo-sessions`)).status).toBe(401);
    expect((await fetch(`${base}/api/admin/demo-sessions/${randomUUID()}`)).status).toBe(401);
  });
});
