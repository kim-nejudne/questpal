import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { costOf, MODELS, PRICES, type ModelId, type Usage } from '@questpal/shared';
import { and, eq, lt, ne, sql, type SQL } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { spendCategories, spendLedger, type LlmPurpose, type SpendCategory } from '../db/schema.js';
import { CAPS, FAMILY_GENERATION_FLOOR, FAMILY_OPUS_LIMIT, STALE_AFTER_MS } from './caps.js';

export interface SpendScope {
  model: ModelId;
  purpose: LlmPurpose;
  /** Required for demo calls: the guest session the per-session cap counts against. */
  sessionId?: string;
}

export type CapName = 'lifetime' | 'monthly' | 'daily' | 'session' | 'opus' | 'generation_floor';
export type Reservation = { ok: true; reservationId: string } | { ok: false; cap: CapName };

const total = (filter?: SQL) =>
  (filter
    ? sql<number>`coalesce(sum(${spendLedger.amountUsd}) filter (where ${filter}), 0)`
    : sql<number>`coalesce(sum(${spendLedger.amountUsd}), 0)`
  ).mapWith(Number);

/**
 * The spend ledger (spec §9.3, A2). Every model call reserves its worst case here first and settles
 * from `usage` afterwards; a reservation that would pass a cap is refused, so the call never runs.
 */
@Injectable()
export class SpendService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SpendService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  async reserve(
    category: SpendCategory,
    worstCaseUsd: number,
    scope: SpendScope,
  ): Promise<Reservation> {
    if (!Number.isFinite(worstCaseUsd) || worstCaseUsd <= 0)
      throw new Error('worstCaseUsd must be a positive number');
    if (category === 'demo' && !scope.sessionId) throw new Error('demo spend needs a sessionId');
    if (!Object.hasOwn(PRICES, scope.model)) throw new Error('unknown model');

    return this.db.transaction(async (tx) => {
      // Reservations in one category queue on this row lock, so each sees every one before it.
      await tx
        .select()
        .from(spendCategories)
        .where(eq(spendCategories.category, category))
        .for('update');

      const now = this.now();
      const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const [spent] = await tx
        .select({
          lifetime: total(),
          monthly: total(sql`${spendLedger.createdAt} >= ${month.toISOString()}`),
          daily: total(sql`${spendLedger.createdAt} >= ${day.toISOString()}`),
          session: total(scope.sessionId ? eq(spendLedger.sessionId, scope.sessionId) : sql`false`),
        })
        .from(spendLedger)
        .where(and(eq(spendLedger.category, category), ne(spendLedger.status, 'released')));

      const cap = this.refusal(category, worstCaseUsd, scope, spent!);
      if (cap) return { ok: false as const, cap };

      const [row] = await tx
        .insert(spendLedger)
        .values({
          category,
          amountUsd: worstCaseUsd,
          status: 'reserved',
          model: scope.model,
          purpose: scope.purpose,
          sessionId: scope.sessionId ?? null,
          createdAt: now,
        })
        .returning({ reservationId: spendLedger.reservationId });
      return { ok: true as const, reservationId: row!.reservationId };
    });
  }

  private refusal(
    category: SpendCategory,
    worst: number,
    scope: SpendScope,
    spent: Record<'lifetime' | 'monthly' | 'daily' | 'session', number>,
  ): CapName | undefined {
    const caps = CAPS[category];
    // The epsilon absorbs float sums (0.1 + 0.2); it is below the ledger's 1e-8 precision.
    const over = (sofar: number, cap?: number) => cap !== undefined && sofar + worst > cap + 1e-9;
    if (over(spent.lifetime, caps.lifetime)) return 'lifetime';
    if (over(spent.monthly, caps.monthly)) return 'monthly';
    if (over(spent.daily, caps.daily)) return 'daily';
    if (over(spent.session, caps.perSession)) return 'session';
    if (category !== 'family') return undefined;
    // A routing signal for the DM only: on 'opus' the caller uses Sonnet. Generation stays on Opus.
    if (
      scope.purpose === 'dm' &&
      scope.model === MODELS.opus &&
      over(spent.lifetime, FAMILY_OPUS_LIMIT)
    )
      return 'opus';
    if (
      (scope.purpose === 'generation' || scope.purpose === 'repair') &&
      caps.lifetime - spent.lifetime < FAMILY_GENERATION_FLOOR
    )
      return 'generation_floor';
    return undefined;
  }

  /**
   * Replaces the reservation's worst case with the call's real cost, releasing the difference.
   * Returns the cost, or null when the reservation is unknown or no longer open (the sweeper got it).
   */
  async settle(reservationId: string, usage: Usage, llmCallId?: string): Promise<number | null> {
    const open = and(
      eq(spendLedger.reservationId, reservationId),
      eq(spendLedger.status, 'reserved'),
    );
    const [row] = await this.db
      .select({
        model: spendLedger.model,
        reserved: spendLedger.amountUsd,
        category: spendLedger.category,
      })
      .from(spendLedger)
      .where(open);
    if (!row) return null;
    const cost = costOf(usage, row.model);
    // The status guard stops a double settle; it needs no category lock.
    const settled = await this.db
      .update(spendLedger)
      .set({ status: 'settled', amountUsd: cost, settledAt: this.now(), llmCallId })
      .where(open)
      .returning({ id: spendLedger.id });
    if (!settled.length) return null;
    if (cost > row.reserved)
      this.logger.warn(
        `Reservation ${reservationId} (${row.category}) cost $${cost}, over its worst case $${row.reserved}`,
      );
    return cost;
  }

  /** For a call that certainly never reached the API: the reservation stops counting. */
  async release(reservationId: string): Promise<boolean> {
    const rows = await this.db
      .update(spendLedger)
      .set({ status: 'released', settledAt: this.now() })
      .where(and(eq(spendLedger.reservationId, reservationId), eq(spendLedger.status, 'reserved')))
      .returning({ id: spendLedger.id });
    return rows.length > 0;
  }

  /** Settles reservations older than 5 minutes at their reserved amount: the call may have run (§9.3). */
  async sweep(): Promise<number> {
    const now = this.now();
    const rows = await this.db
      .update(spendLedger)
      .set({ status: 'settled', settledAt: now })
      .where(
        and(
          eq(spendLedger.status, 'reserved'),
          lt(spendLedger.createdAt, new Date(now.getTime() - STALE_AFTER_MS)),
        ),
      )
      .returning({
        reservationId: spendLedger.reservationId,
        category: spendLedger.category,
        amountUsd: spendLedger.amountUsd,
      });
    for (const r of rows)
      this.logger.warn(
        `Settled stale reservation ${r.reservationId} (${r.category}) at its reserved $${r.amountUsd}`,
      );
    return rows.length;
  }

  private async sweepLogged(): Promise<void> {
    try {
      await this.sweep();
    } catch (err) {
      // The error's name only: a driver message can quote the query.
      this.logger.error(`Spend sweep failed: ${err instanceof Error ? err.name : 'unknown'}`);
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.sweepLogged();
    this.timer = setInterval(() => void this.sweepLogged(), STALE_AFTER_MS).unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }
}
