import { Logger } from '@nestjs/common';
import { costOf, MODELS } from '@questpal/shared';
import { eq, ne, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { spendLedger, type SpendCategory } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { CAPS } from './caps.js';
import { SpendService, type SpendScope } from './spend.service.js';

let database: Database;
let clock: Date;
let spend: SpendService;

beforeAll(async () => {
  database = await testDatabase();
  spend = new SpendService(
    database.db,
    () => clock,
    new AlertService({}, database.db, () => clock),
  );
});
afterAll(() => database.close());
beforeEach(async () => {
  await database.db.delete(spendLedger);
  clock = new Date('2027-03-10T12:00:00Z');
});

const sonnetDm = (sessionId?: string): SpendScope => ({
  model: MODELS.sonnet,
  purpose: 'dm',
  sessionId,
});

/** What the ledger counts for a category: every reserved or settled amount. */
async function committed(category: SpendCategory): Promise<number> {
  const [row] = await database.db
    .select({ usd: sql`coalesce(sum(${spendLedger.amountUsd}), 0)`.mapWith(Number) })
    .from(spendLedger)
    .where(sql`${spendLedger.category} = ${category} and ${spendLedger.status} <> 'released'`);
  return row!.usd;
}

/** A settled row from the past, for spend that would take too many calls to build up. */
const seed = (category: SpendCategory, amountUsd: number, createdAt: Date) =>
  database.db.insert(spendLedger).values({
    category,
    amountUsd,
    status: 'settled',
    model: MODELS.sonnet,
    purpose: 'dm',
    sessionId: 'old',
    createdAt,
  });

const parallel = (n: number, run: (i: number) => ReturnType<SpendService['reserve']>) =>
  Promise.all(Array.from({ length: n }, (_, i) => run(i)));

describe('50 parallel reservations never pass a cap', () => {
  it('demo per-session cap $0.30', async () => {
    const results = await parallel(50, () => spend.reserve('demo', 0.04, sonnetDm('s1')));
    expect(results.filter((r) => r.ok)).toHaveLength(7);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.cap === 'session')).toBe(true);
    expect(await committed('demo')).toBeCloseTo(0.28, 8);
  });

  it('demo daily cap $1.50, and the next UTC day starts fresh', async () => {
    const results = await parallel(50, (i) => spend.reserve('demo', 0.07, sonnetDm(`s${i}`)));
    expect(results.filter((r) => r.ok)).toHaveLength(21);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, cap: 'daily' });
    expect(await committed('demo')).toBeLessThanOrEqual(CAPS.demo.daily!);

    clock = new Date('2027-03-11T00:00:00Z');
    expect((await spend.reserve('demo', 0.07, sonnetDm('next-day'))).ok).toBe(true);
  });

  it('demo monthly cap $7.50, and the next UTC month starts fresh', async () => {
    for (let day = 1; day <= 5; day++) {
      clock = new Date(Date.UTC(2027, 2, day, 9));
      await parallel(50, (i) => spend.reserve('demo', 0.07, sonnetDm(`d${day}-${i}`)));
    }
    clock = new Date(Date.UTC(2027, 2, 6, 9));
    const results = await parallel(50, (i) => spend.reserve('demo', 0.07, sonnetDm(`d6-${i}`)));
    expect(results.filter((r) => r.ok)).toHaveLength(2); // 5 × $1.47 + 2 × $0.07 = $7.49
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, cap: 'monthly' });
    expect(await committed('demo')).toBeLessThanOrEqual(CAPS.demo.monthly!);

    clock = new Date(Date.UTC(2027, 3, 1, 0));
    expect((await spend.reserve('demo', 0.07, sonnetDm('april'))).ok).toBe(true);
  });

  it('demo lifetime cap $45 counts every earlier month', async () => {
    await seed('demo', 44.9, new Date('2026-12-15T12:00:00Z'));
    const results = await parallel(50, (i) => spend.reserve('demo', 0.04, sonnetDm(`s${i}`)));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, cap: 'lifetime' });
    expect(await committed('demo')).toBeLessThanOrEqual(45);
  });

  it.each([
    ['family', 0.6, 41, { model: MODELS.sonnet, purpose: 'dm' }],
    ['testing', 0.4, 47, { model: MODELS.haiku, purpose: 'judge' }],
    ['reserve', 0.07, 42, { model: MODELS.opus, purpose: 'generation' }],
  ] as const)('%s lifetime cap', async (category, amount, fits, scope) => {
    const results = await parallel(50, () => spend.reserve(category, amount, scope));
    expect(results.filter((r) => r.ok)).toHaveLength(fits);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, cap: 'lifetime' });
    expect(await committed(category)).toBeLessThanOrEqual(CAPS[category].lifetime);
  });

  it('fills a cap exactly despite float sums ($0.10 + $0.20 = $0.30)', async () => {
    expect((await spend.reserve('demo', 0.1, sonnetDm('s1'))).ok).toBe(true);
    expect((await spend.reserve('demo', 0.2, sonnetDm('s1'))).ok).toBe(true);
    expect(await spend.reserve('demo', 0.00000001, sonnetDm('s1'))).toEqual({
      ok: false,
      cap: 'session',
    });
  });

  it('categories do not share a budget', async () => {
    await seed('family', 25, new Date('2027-01-01T00:00:00Z'));
    expect((await spend.reserve('demo', 0.04, sonnetDm('s1'))).ok).toBe(true);
    expect((await spend.reserve('family', 0.01, sonnetDm())).ok).toBe(false);
  });
});

describe('family routing limits', () => {
  it('refuses the Opus DM past $20 but lets Sonnet carry on to $25', async () => {
    await seed('family', 19.9, new Date('2027-02-01T00:00:00Z'));
    const opus = { model: MODELS.opus, purpose: 'dm' } as const;
    expect(await spend.reserve('family', 0.2, opus)).toEqual({ ok: false, cap: 'opus' });
    expect((await spend.reserve('family', 0.05, opus)).ok).toBe(true);
    expect((await spend.reserve('family', 0.2, sonnetDm())).ok).toBe(true);
  });

  it('blocks generation when less than $1 is left, while play continues', async () => {
    await seed('family', 24.1, new Date('2027-02-01T00:00:00Z'));
    const generation = { model: MODELS.opus, purpose: 'generation' } as const;
    expect(await spend.reserve('family', 0.37, generation)).toEqual({
      ok: false,
      cap: 'generation_floor',
    });
    // A generation's Opus repair (L6) holds the same floor.
    expect(await spend.reserve('family', 0.37, { model: MODELS.opus, purpose: 'repair' })).toEqual({
      ok: false,
      cap: 'generation_floor',
    });
    expect((await spend.reserve('family', 0.3, sonnetDm())).ok).toBe(true);
  });

  it('allows generation with $1 or more left', async () => {
    await seed('family', 23.5, new Date('2027-02-01T00:00:00Z'));
    const generation = { model: MODELS.opus, purpose: 'generation' } as const;
    expect((await spend.reserve('family', 0.37, generation)).ok).toBe(true);
  });
});

describe('settle and release', () => {
  const usage = {
    input_tokens: 500,
    cache_creation_input_tokens: 1000,
    cache_read_input_tokens: 10_000,
    output_tokens: 125,
  };

  it('settle releases the difference between worst case and real cost', async () => {
    const first = await spend.reserve('demo', 0.25, sonnetDm('s1'));
    expect(await spend.reserve('demo', 0.1, sonnetDm('s1'))).toEqual({ ok: false, cap: 'session' });

    const cost = await spend.settle(first.ok ? first.reservationId : '', usage);
    expect(cost).toBeCloseTo(costOf(usage, MODELS.sonnet), 10);
    expect(await committed('demo')).toBeCloseTo(0.00575, 8);
    expect((await spend.reserve('demo', 0.1, sonnetDm('s1'))).ok).toBe(true);
  });

  it('prices usage with the model the reservation was made for', async () => {
    const r = await spend.reserve('family', 1, { model: MODELS.opus, purpose: 'dm' });
    expect(await spend.settle(r.ok ? r.reservationId : '', usage)).toBeCloseTo(
      costOf(usage, MODELS.opus),
      10,
    );
  });

  it('settles a reservation only once', async () => {
    const r = await spend.reserve('demo', 0.1, sonnetDm('s1'));
    const id = r.ok ? r.reservationId : '';
    expect(await spend.settle(id, usage)).not.toBeNull();
    expect(await spend.settle(id, { input_tokens: 9_000_000, output_tokens: 0 })).toBeNull();
    expect(await committed('demo')).toBeCloseTo(0.00575, 8);
  });

  it('records a cost above the worst case as billed, and warns with amounts only', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const r = await spend.reserve('demo', 0.001, sonnetDm('s1'));
    const id = r.ok ? r.reservationId : '';
    expect(await spend.settle(id, usage)).toBeCloseTo(0.00575, 10);
    expect(await committed('demo')).toBeCloseTo(0.00575, 8);
    expect(String(warn.mock.calls[0]![0])).toBe(
      `Reservation ${id} (demo) cost $${costOf(usage, MODELS.sonnet)}, over its worst case $0.001`,
    );
    warn.mockRestore();
  });

  it('release stops a reservation counting', async () => {
    const r = await spend.reserve('demo', 0.3, sonnetDm('s1'));
    expect(await spend.release(r.ok ? r.reservationId : '')).toBe(true);
    expect(await committed('demo')).toBe(0);
    expect((await spend.reserve('demo', 0.3, sonnetDm('s1'))).ok).toBe(true);
  });

  it('rejects a demo reservation with no session and a non-positive worst case', async () => {
    await expect(
      spend.reserve('demo', 0.1, { model: MODELS.sonnet, purpose: 'dm' }),
    ).rejects.toThrow('sessionId');
    await expect(spend.reserve('family', 0, sonnetDm())).rejects.toThrow('positive');
    await expect(
      spend.reserve('family', 0.1, { model: 'claude-x' as never, purpose: 'dm' }),
    ).rejects.toThrow('unknown model');
    await expect(spend.reserve('family', Number.NaN, sonnetDm())).rejects.toThrow('positive');
  });
});

describe('the stale-reservation sweeper', () => {
  const statusOf = async (reservationId: string) =>
    (
      await database.db
        .select({ status: spendLedger.status, amountUsd: spendLedger.amountUsd })
        .from(spendLedger)
        .where(eq(spendLedger.reservationId, reservationId))
    )[0];

  it('settles reservations older than 5 minutes at their reserved amount, and logs them', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const stale = await spend.reserve('demo', 0.2, sonnetDm('s1'));
    clock = new Date(clock.getTime() + 2 * 60_000);
    const fresh = await spend.reserve('demo', 0.05, sonnetDm('s2'));
    const staleId = stale.ok ? stale.reservationId : '';
    const freshId = fresh.ok ? fresh.reservationId : '';

    clock = new Date(clock.getTime() + 4 * 60_000); // stale is 6 min old, fresh 4 min
    expect(await spend.sweep()).toBe(1);
    expect(await statusOf(staleId)).toEqual({ status: 'settled', amountUsd: 0.2 });
    expect(await statusOf(freshId)).toEqual({ status: 'reserved', amountUsd: 0.05 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toBe(
      `Settled stale reservation ${staleId} (demo) at its reserved $0.2`,
    );

    // The call's late answer can no longer lower what the sweeper settled.
    expect(await spend.settle(staleId, { input_tokens: 1, output_tokens: 1 })).toBeNull();
    warn.mockRestore();
  });

  it('sweeps on start-up', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const r = await spend.reserve('family', 0.5, sonnetDm());
    clock = new Date(clock.getTime() + 10 * 60_000);
    const service = new SpendService(
      database.db,
      () => clock,
      new AlertService({}, database.db, () => clock),
    );
    await service.onApplicationBootstrap();
    service.onModuleDestroy();
    expect((await statusOf(r.ok ? r.reservationId : ''))?.status).toBe('settled');
    expect(await database.db.$count(spendLedger, ne(spendLedger.status, 'settled'))).toBe(0);
    vi.restoreAllMocks();
  });

  it('sweeps again every 5 minutes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const service = new SpendService(
      database.db,
      () => clock,
      new AlertService({}, database.db, () => clock),
    );
    const sweep = vi.spyOn(service, 'sweep').mockResolvedValue(0);
    try {
      await service.onApplicationBootstrap();
      expect(sweep).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(5 * 60_000);
      expect(sweep).toHaveBeenCalledTimes(2);
      service.onModuleDestroy();
      vi.advanceTimersByTime(5 * 60_000);
      expect(sweep).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
