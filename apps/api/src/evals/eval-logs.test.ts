import { MODELS, type EvalLogs, type EvalRunIngest, type GenerationStep } from '@questpal/shared';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import {
  evalRuns,
  generationRuns,
  guestSessions,
  llmCalls,
  playthroughs,
  tables,
  turns,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { PlayRepository } from '../play/play.repository.js';
import { seedTestOneShot } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { eq } from 'drizzle-orm';

const TOKEN = 'eval-ingest-token-for-tests-0123456789';
const SECRET = 'Bramble whispers the goblin password';
const step = (s: Partial<GenerationStep> & Pick<GenerationStep, 'step' | 'status'>): GenerationStep => ({ inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0, ...s }); // prettier-ignore

describe('§8 measurements: the logs and the ingest (F79a)', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  const auth = { authorization: `Bearer ${TOKEN}` };
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
  const post = (body: unknown) =>
    fetch(`${base}/api/admin/eval-runs`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }); // prettier-ignore

  beforeAll(async () => {
    database = await testDatabase();
    const db = database.db;
    const play = new PlayRepository(db, new TableHub());
    const versionId = await seedTestOneShot(db);
    const playthrough = () => play.create({ campaignVersionId: versionId, ageGroup: '9-10', heroes: [{ name: 'Wren', archetype: 'protector' }] }); // prettier-ignore

    // Two demo sessions, one with two turns.
    const sessions = await db.insert(guestSessions).values([{ oneShotId: 'x', ageGroup: '9-10' }, { oneShotId: 'x', ageGroup: '9-10' }]).returning(); // prettier-ignore
    const demoTurns: string[] = [];
    for (const [i, s] of sessions.entries()) {
      const p = await playthrough();
      await db.update(playthroughs).set({ guestSessionId: s.id }).where(eq(playthroughs.id, p));
      for (let r = 0; r <= i; r++) {
        const [t] = await db.insert(turns).values({ playthroughId: p, roundNo: r, mode: 'demo', actions: [{ heroId: 'h', text: SECRET }] }).returning(); // prettier-ignore
        demoTurns.push(t!.id);
      }
    }
    // A family table: two gathered rounds (3 and 1 messages), an opening scene with none.
    const fp = await playthrough();
    const [table] = await db.insert(tables).values({ playthroughId: fp, code: 'ABCD', joinTokenHash: 'h', sessionNo: 1 }).returning(); // prettier-ignore
    const round = async (n: number, messages: number) =>
      (await db.insert(turns).values({ playthroughId: fp, tableId: table!.id, roundNo: n, mode: 'family', actions: Array.from({ length: messages }, () => ({ heroId: 'h', text: SECRET })) }).returning())[0]!.id; // prettier-ignore
    const opening = await round(0, 0);
    const r1 = await round(1, 3);
    const r2 = await round(2, 1);

    // Sonnet: 1,000 input of which 800 read from the cache and 100 written; 100 out.
    const dm = (turnId: string | null, over: Partial<typeof llmCalls.$inferInsert> = {}) => ({ turnId, category: 'demo' as const, purpose: 'dm' as const, model: MODELS.sonnet, promptHash: 'c'.repeat(64), inputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 100, outputTokens: 100, costUsd: 0.00055, ttftMs: 800, totalMs: 4000, toolCalls: [{ name: 'give_gold', input: { note: SECRET } }], createdAt: daysAgo(1), ...over }); // prettier-ignore
    await db.insert(llmCalls).values([
      ...demoTurns.map((t) => dm(t)),
      dm(demoTurns[0]!, { createdAt: daysAgo(40) }), // outside the 30 days
      dm(demoTurns[0]!, { purpose: 'classifier' }), // not a DM call
      dm(opening, { category: 'family', ttftMs: 1000, totalMs: 6000 }),
      dm(r1, { category: 'family', ttftMs: 600, totalMs: 2000 }),
      dm(r1, { category: 'family', ttftMs: null, totalMs: null }), // a tool round, untimed
      dm(r2, {
        category: 'family',
        error: 'api_529',
        ttftMs: 5,
        totalMs: 5,
        createdAt: new Date(),
      }), // newest; failed: no timing counted
    ]);

    // Generation: valid first try; repaired once; never valid; never reached validation.
    await db.insert(generationRuns).values([
      { inputs: {}, category: 'reserve', status: 'stored', steps: [step({ step: 'validate', status: 'ok' }), step({ step: 'balance', status: 'ok', inTarget: { before: 3, after: 4, of: 4 } })] }, // prettier-ignore
      { inputs: {}, category: 'reserve', status: 'stored', steps: [step({ step: 'validate', status: 'failed', issues: ['schema x'] }), step({ step: 'repair', status: 'ok' }), step({ step: 'validate', status: 'ok' }), step({ step: 'balance', status: 'ok', inTarget: { before: 1, after: 3, of: 3 } }), step({ step: 'balance', status: 'ok', inTarget: { before: 3, after: 3, of: 3 } })] }, // prettier-ignore
      { inputs: {}, category: 'reserve', status: 'failed', steps: [step({ step: 'validate', status: 'failed' }), step({ step: 'validate', status: 'failed' })] }, // prettier-ignore
      {
        inputs: {},
        category: 'reserve',
        status: 'rejected',
        steps: [step({ step: 'gate', status: 'rejected' })],
      },
      { inputs: {}, category: 'reserve', status: 'stored', createdAt: daysAgo(40), steps: [step({ step: 'validate', status: 'ok' })] }, // prettier-ignore
    ]);

    app = await createApp(database, { logger: false, evalIngestToken: TOKEN });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });

  it('the logs need the eval token', async () => {
    expect((await fetch(`${base}/api/admin/eval-runs/logs`)).status).toBe(401);
    const wrong = await fetch(`${base}/api/admin/eval-runs/logs`, { headers: { authorization: 'Bearer wrong' } }); // prettier-ignore
    expect(wrong.status).toBe(401);
  });

  it('the logs hold the 30-day aggregates each $0 row needs, and no ids or text', async () => {
    const res = await fetch(`${base}/api/admin/eval-runs/logs`, { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.text();
    expect(body).not.toContain('Bramble');
    expect(body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/); // no uuid
    const logs = JSON.parse(body) as EvalLogs;
    // Sonnet uncached: 1,000 × $2 + 100 × $10 per million = $0.003 a call; 3 calls over 2 sessions.
    expect(logs.caching.sessions).toBe(2);
    expect(logs.caching.usd).toBeCloseTo(3 * 0.00055, 8);
    expect(logs.caching.uncachedUsd).toBeCloseTo(3 * 0.003, 8);
    expect(logs).toMatchObject({
      days: 30,
      dm: { model: MODELS.sonnet, promptHash: 'c'.repeat(64) },
      rounds: { rounds: 2, messages: 4, dmCalls: 3 },
      generation: { runs: 3, firstTry: 1, repaired: 2 },
      // Each run's first balance pass only.
      balance: { campaigns: 2, encounters: 7, before: 4, after: 7 },
    });
    // 3 demo calls (800/4000) + the opening (1000/6000) + r1's timed call (600/2000).
    expect(logs.streaming.calls).toBe(5);
    expect(logs.streaming.ttftMs).toBeCloseTo((3 * 800 + 1000 + 600) / 5, 6);
    expect(logs.streaming.totalMs).toBeCloseTo((3 * 4000 + 6000 + 2000) / 5, 6);
  });

  const measured: EvalRunIngest = {
    suite: 'measure-streaming',
    model: MODELS.sonnet,
    promptHash: 'a'.repeat(64),
    scores: {},
    costUsd: 0,
    gitSha: 'abc1234',
    measures: { wait: { before: 4000, after: 800, n: 5 } },
  };

  it('stores a measure- run with its before/after', async () => {
    expect((await post(measured)).status).toBe(201);
    const [row] = await database.db.select().from(evalRuns).where(eq(evalRuns.suite, 'measure-streaming')); // prettier-ignore
    expect(row!.measures).toEqual({ wait: { before: 4000, after: 800, n: 5 } });
  });

  it('stores a paid measure- run that went wrong with its cost and no measures (F79b)', async () => {
    expect((await post({ ...measured, suite: 'measure-guardrails', measures: undefined, costUsd: 0.3 })).status).toBe(201); // prettier-ignore
    const [row] = await database.db.select().from(evalRuns).where(eq(evalRuns.suite, 'measure-guardrails')); // prettier-ignore
    expect(row).toMatchObject({ costUsd: 0.3, measures: null });
  });

  it("refuses measures that aren't the row's, and measures on an ordinary run", async () => {
    const bad = [
      { ...measured, suite: 'measure-vibes' }, // no such row
      { ...measured, suite: 'measure-constructor' }, // not a row, though `in` says so
      { ...measured, measures: { constructor: { before: 1, after: 2, n: 1 } } },
      { ...measured, measures: {} },
      { ...measured, measures: { 'usd-per-session': { before: 1, after: 0.5, n: 2 } } }, // caching's metric
      { ...measured, measures: { wait: { before: 4000, after: 800, n: 5, note: SECRET } } },
      { ...measured, measures: { wait: { before: -1, after: 800, n: 5 } } },
      { ...measured, suite: 'dm' }, // measures on an eval suite
    ];
    for (const b of bad) expect((await post(b)).status, JSON.stringify(b)).toBe(400);
  });
});
