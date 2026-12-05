import { MODELS, type LabData } from '@questpal/shared';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { evalRuns, guestSessions, llmCalls, spendLedger } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { AlertService } from '../alerts/alert.service.js';
import { SpendService } from '../spend/spend.service.js';
import { LAB_TTL_MS, LabService } from './lab.module.js';

const HASH_V1 = 'a'.repeat(64);
const HASH_V2 = 'b'.repeat(64);
const SECRET = 'Bramble whispers the goblin password';

describe('GET /api/lab', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

  beforeAll(async () => {
    database = await testDatabase();
    const db = database.db;
    const ok = (value: number) => ({ value, n: 10, ok: value >= 0.9 });
    await db.insert(evalRuns).values([
      { suite: 'dm', model: MODELS.sonnet, promptHash: HASH_V1, scores: { 'tool-accuracy': ok(0.8) }, costUsd: 1.1, gitSha: '1111111', createdAt: daysAgo(5) }, // prettier-ignore
      { suite: 'dm', model: MODELS.sonnet, promptHash: HASH_V1, scores: { 'tool-accuracy': ok(0.85) }, costUsd: 1.2, gitSha: '2222222', createdAt: daysAgo(4) }, // prettier-ignore
      { suite: 'dm', model: MODELS.sonnet, promptHash: HASH_V2, scores: { 'tool-accuracy': ok(0.95) }, costUsd: 1.3, gitSha: '3333333', createdAt: daysAgo(2) }, // prettier-ignore
      { suite: 'dm', model: MODELS.opus, promptHash: HASH_V2, scores: { 'tool-accuracy': ok(1) }, costUsd: 2, gitSha: '4444444', createdAt: daysAgo(1) }, // prettier-ignore
      { suite: 'classifiers', model: MODELS.haiku, promptHash: HASH_V1, scores: { 'classifier-false-positives': { value: 0, n: 40, ok: true } }, costUsd: 0.03, gitSha: '5555555', createdAt: daysAgo(3) }, // prettier-ignore
      // §8 (F79a): measurements are their own section, newest run of each, never a suite.
      { suite: 'measure-streaming', model: MODELS.sonnet, promptHash: HASH_V1, scores: {}, measures: { wait: { before: 5000, after: 900, n: 10 } }, costUsd: 0, gitSha: '6666666', createdAt: daysAgo(6) }, // prettier-ignore
      { suite: 'measure-streaming', model: MODELS.sonnet, promptHash: HASH_V2, scores: {}, measures: { wait: { before: 4200, after: 850, n: 300 } }, costUsd: 0, gitSha: '7777777', createdAt: daysAgo(1) }, // prettier-ignore
      { suite: 'measure-rag', model: MODELS.haiku, promptHash: HASH_V1, scores: {}, measures: { crossover: { before: null, after: 18, n: 100 } }, costUsd: 0.02, gitSha: '8888888', createdAt: daysAgo(2) }, // prettier-ignore
      // F79b: a paid run that went wrong posts only its cost; the last good card stays.
      { suite: 'measure-streaming', model: MODELS.sonnet, promptHash: HASH_V2, scores: {}, costUsd: 0.4, gitSha: 'aaaaaaa', createdAt: daysAgo(0.5) }, // prettier-ignore
      { suite: 'measure-retired', model: MODELS.haiku, promptHash: HASH_V1, scores: {}, measures: { x: { before: 1, after: 2, n: 1 } }, costUsd: 0, gitSha: '9999999', createdAt: daysAgo(2) }, // prettier-ignore
    ]);
    const [session] = await db
      .insert(guestSessions)
      .values({ oneShotId: 'x', ageGroup: '9-10' })
      .returning();
    const dm = (createdAt: Date, input: number, read: number, write: number) => ({ category: 'demo' as const, purpose: 'dm' as const, model: MODELS.sonnet, inputTokens: input, cacheReadTokens: read, cacheWriteTokens: write, outputTokens: 300, costUsd: 0.004, toolCalls: [{ name: 'give_gold', input: { note: SECRET } }], createdAt }); // prettier-ignore
    await db.insert(llmCalls).values([
      dm(daysAgo(1), 200, 6000, 0),
      dm(daysAgo(2), 200, 0, 1600),
      dm(daysAgo(8), 9000, 0, 0), // outside the 7-day window
      { ...dm(daysAgo(1), 5000, 0, 0), purpose: 'classifier' as const }, // not a DM call
    ]);
    const spend = (category: 'demo' | 'family', amountUsd: number, status: 'settled' | 'released') => ({ category, amountUsd, status, model: MODELS.sonnet, purpose: 'dm' as const, sessionId: session!.id, createdAt: daysAgo(1) }); // prettier-ignore
    await db
      .insert(spendLedger)
      .values([
        spend('demo', 0.25, 'settled'),
        spend('demo', 0.5, 'settled'),
        spend('demo', 9, 'released'),
        spend('family', 1.5, 'settled'),
      ]);
    app = await createApp(database, { logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });

  it('is public, and returns only aggregates: latest per suite and model, history per prompt version, spend totals, cache rate', async () => {
    const res = await fetch(`${base}/api/lab`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    const body = await res.json();
    const at = (_daysAgo: number): unknown => expect.stringMatching(/^\d{4}-\d\d-\d\dT/);
    expect(body).toEqual({
      suites: [
        {
          suite: 'classifiers',
          model: MODELS.haiku,
          versions: [{ promptHash: HASH_V1, runs: 1, lastRunAt: at(3), costUsd: 0.03, gitSha: '5555555', scores: { 'classifier-false-positives': { value: 0, n: 40, ok: true } } }], // prettier-ignore
        },
        {
          suite: 'dm',
          model: MODELS.opus,
          versions: [{ promptHash: HASH_V2, runs: 1, lastRunAt: at(1), costUsd: 2, gitSha: '4444444', scores: { 'tool-accuracy': { value: 1, n: 10, ok: true } } }], // prettier-ignore
        },
        {
          suite: 'dm',
          model: MODELS.sonnet,
          // Newest version first; v1's entry is its newest run (2 runs).
          versions: [
            { promptHash: HASH_V2, runs: 1, lastRunAt: at(2), costUsd: 1.3, gitSha: '3333333', scores: { 'tool-accuracy': { value: 0.95, n: 10, ok: true } } }, // prettier-ignore
            { promptHash: HASH_V1, runs: 2, lastRunAt: at(4), costUsd: 1.2, gitSha: '2222222', scores: { 'tool-accuracy': { value: 0.85, n: 10, ok: false } } }, // prettier-ignore
          ],
        },
      ],
      measurements: [
        { id: 'rag', model: MODELS.haiku, promptHash: HASH_V1, ranAt: at(2), costUsd: 0.02, gitSha: '8888888', measures: { crossover: { before: null, after: 18, n: 100 } } }, // prettier-ignore
        { id: 'streaming', model: MODELS.sonnet, promptHash: HASH_V2, ranAt: at(1), costUsd: 0, gitSha: '7777777', measures: { wait: { before: 4200, after: 850, n: 300 } } }, // prettier-ignore
      ],
      spend: [
        { category: 'demo', spentUsd: 0.75, capUsd: 45 },
        { category: 'family', spentUsd: 1.5, capUsd: 25 },
        // The eval ledger: the sum of every posted run.
        { category: 'testing', spentUsd: expect.closeTo(6.05, 6) as unknown as number, capUsd: 19 },
        { category: 'reserve', spentUsd: 0, capUsd: 3 },
      ],
      // DM calls of the last 7 days: 6000 read of 8000 input tokens.
      cache: { days: 7, calls: 2, hitRate: 0.75 },
    });
  });

  it('never carries a session, a tool argument, model text or a per-call cost', async () => {
    const text = await (await fetch(`${base}/api/lab`)).text();
    const [session] = await database.db.select({ id: guestSessions.id }).from(guestSessions);
    for (const leak of [session!.id, SECRET, 'give_gold', '0.004', 'sessionId', 'toolCalls'])
      expect(text).not.toContain(leak);
  });

  it('with no runs and no DM calls: empty suites and no hit rate', async () => {
    const empty = await testDatabase();
    const other = await createApp(empty, { logger: false });
    await other.listen(0, '127.0.0.1');
    try {
      const body = (await (await fetch(`${await other.getUrl()}/api/lab`)).json()) as LabData;
      expect(body.suites).toEqual([]);
      expect(body.measurements).toEqual([]);
      expect(body.cache).toEqual({ days: 7, calls: 0, hitRate: null });
    } finally {
      await other.close();
      await empty.close();
    }
  });
});

describe('LabService', () => {
  it('answers from memory for a minute, then reads again; drops metrics it no longer knows', async () => {
    const database = await testDatabase();
    try {
      const db = database.db;
      let now = new Date('2027-03-10T12:00:00Z');
      const clock = () => now;
      const lab = new LabService(db, clock, new SpendService(db, clock, new AlertService({}, db, clock))); // prettier-ignore
      const run = { suite: 'dm', model: MODELS.sonnet, promptHash: HASH_V1, costUsd: 1, gitSha: '1111111', createdAt: now }; // prettier-ignore
      await db.insert(evalRuns).values({ ...run, scores: { 'tool-accuracy': { value: 1, n: 1, ok: true }, 'retired-metric': { value: 0, n: 1, ok: false } } }); // prettier-ignore
      const first = await lab.data();
      expect(first.suites[0]!.versions[0]!.scores).toEqual({ 'tool-accuracy': { value: 1, n: 1, ok: true } }); // prettier-ignore

      await db.insert(evalRuns).values({ ...run, promptHash: HASH_V2, scores: {}, createdAt: new Date('2027-03-10T12:00:01Z') }); // prettier-ignore
      now = new Date(now.getTime() + LAB_TTL_MS - 1);
      expect(await lab.data()).toEqual(first);

      now = new Date(now.getTime() + 1);
      expect((await lab.data()).suites[0]!.versions.map((v) => v.promptHash)).toEqual([HASH_V2, HASH_V1]); // prettier-ignore
    } finally {
      await database.close();
    }
  });
});
