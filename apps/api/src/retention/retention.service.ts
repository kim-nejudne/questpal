// §9.6 guest data retention: the hourly job rolls up recent days, deletes guest transcripts after 30 days
// (the aggregates stay, without text) and keeps only today's IP salt (DECISIONS 61).
import { Inject, Injectable, Logger, Module } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, count, eq, gte, isNotNull, lt, ne, sql, sum, type AnyColumn } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  dailyRollups,
  guestSessions,
  ipSalts,
  llmCalls,
  safetyFlags,
  type SpendCategory,
} from '../db/schema.js';
import { STRIKES_TO_END } from '../guardrails/redirects.js';

export const RETENTION_DAYS = 30;
/** Days the job re-counts each hour. Older days stay as counted, while their sessions were all there. */
export const ROLLUP_DAYS = 7;
const DAY_MS = 86_400_000;
const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const dayOf = (column: AnyColumn) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD')`;

type Rollup = typeof dailyRollups.$inferInsert;

@Injectable()
export class RetentionService {
  private readonly logger = new Logger('Retention');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async hourly(): Promise<void> {
    try {
      await this.run();
    } catch (err) {
      this.logger.error(`Retention run failed: ${(err as Error).name}`);
    }
  }

  /** Rolls up first, so a day's counts are taken before any of its sessions go. Idempotent. */
  async run(): Promise<void> {
    const now = this.now();
    const today = utcDay(now);
    await this.rollUp(new Date(`${utcDay(new Date(now.getTime() - (ROLLUP_DAYS - 1) * DAY_MS))}T00:00:00Z`)); // prettier-ignore
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
    // The session cascades to its playthrough (rolling summary), turns, events, heroes and flags.
    await this.db.delete(guestSessions).where(lt(guestSessions.createdAt, cutoff));
    // Demo calls keep their numbers; the DM tool arguments are model text (story) and go. A day early,
    // so a call late in a session (the guest cookie lasts 24 h) never outlives the session's text.
    const callCutoff = new Date(cutoff.getTime() + DAY_MS);
    await this.db
      .update(llmCalls)
      .set({ toolCalls: null })
      .where(and(eq(llmCalls.category, 'demo'), lt(llmCalls.createdAt, callCutoff), isNotNull(llmCalls.toolCalls))); // prettier-ignore
    await this.db.delete(ipSalts).where(ne(ipSalts.day, today));
  }

  /** Re-counts every UTC day from `since` (a midnight) to now into `daily_rollups`. */
  private async rollUp(since: Date): Promise<void> {
    const tokens = sql`${llmCalls.inputTokens} + ${llmCalls.cacheWriteTokens} + ${llmCalls.cacheReadTokens} + ${llmCalls.outputTokens}`; // prettier-ignore
    const [calls, sessions, completions, flagged] = await Promise.all([
      this.db
        .select({
          day: dayOf(llmCalls.createdAt),
          category: llmCalls.category,
          calls: count(),
          tokens: sum(tokens),
          costUsd: sum(llmCalls.costUsd),
        }) // prettier-ignore
        .from(llmCalls)
        .where(gte(llmCalls.createdAt, since))
        .groupBy(sql`1`, llmCalls.category),
      this.db
        .select({ day: dayOf(guestSessions.createdAt), n: count() })
        .from(guestSessions)
        .where(gte(guestSessions.createdAt, since))
        .groupBy(sql`1`),
      // As /admin counts them (DECISIONS 59): ended on that day, not by 3 strikes.
      this.db
        .select({ day: dayOf(guestSessions.lastActiveAt), n: count() })
        .from(guestSessions)
        .where(
          and(
            eq(guestSessions.status, 'ended'),
            gte(guestSessions.lastActiveAt, since),
            lt(guestSessions.strikes, STRIKES_TO_END),
          ),
        ) // prettier-ignore
        .groupBy(sql`1`),
      this.db
        .select({ day: dayOf(safetyFlags.createdAt), n: count() })
        .from(safetyFlags)
        .where(and(isNotNull(safetyFlags.guestSessionId), gte(safetyFlags.createdAt, since)))
        .groupBy(sql`1`),
    ]);
    const rows = new Map<string, Rollup>();
    const row = (day: string, category: SpendCategory) => {
      const key = `${day}/${category}`;
      if (!rows.has(key)) rows.set(key, { day, category, calls: 0, tokens: 0, costUsd: 0, demoSessions: 0, completions: 0, flags: 0 }); // prettier-ignore
      return rows.get(key)!;
    };
    for (const c of calls) Object.assign(row(c.day, c.category), { calls: c.calls, tokens: Number(c.tokens), costUsd: Number(c.costUsd) }); // prettier-ignore
    for (const s of sessions) row(s.day, 'demo').demoSessions = s.n;
    for (const s of completions) row(s.day, 'demo').completions = s.n;
    for (const f of flagged) row(f.day, 'demo').flags = f.n;
    if (!rows.size) return;
    await this.db
      .insert(dailyRollups)
      .values([...rows.values()])
      .onConflictDoUpdate({
        target: [dailyRollups.day, dailyRollups.category],
        set: {
          calls: sql`excluded.calls`,
          tokens: sql`excluded.tokens`,
          costUsd: sql`excluded.cost_usd`,
          demoSessions: sql`excluded.demo_sessions`,
          completions: sql`excluded.completions`,
          flags: sql`excluded.flags`,
        },
      });
  }
}

@Module({ providers: [RetentionService] })
export class RetentionModule {}
