// Visitor limits for the public demo (spec §9.3, §9.6): 3 sessions a day per IP hash, ≤8 sessions
// playing at once, 6 turns a minute per session and 30 an hour per IP. The IP is kept only as an
// HMAC under a salt that rotates each UTC day.
import { createHmac, randomBytes } from 'node:crypto';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import {
  DAILY_LIMIT_MESSAGE,
  DEMO_BUSY_MESSAGE,
  DEMO_SESSIONS_PER_DAY,
  SLOW_DOWN_MESSAGE,
} from '@questpal/shared';
import { and, count, eq, gt, gte, ne, sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { guestSessions, ipSalts } from '../db/schema.js';

export type DemoLimitsConfig = {
  sessionsPerIpPerDay: number;
  maxConcurrent: number;
  /** A session counts as playing while active and seen within this window. */
  activeWindowMs: number;
  turnsPerMinute: number;
  turnsPerHourPerIp: number;
};

export const DEMO_LIMITS: DemoLimitsConfig = {
  sessionsPerIpPerDay: DEMO_SESSIONS_PER_DAY,
  maxConcurrent: 8,
  activeWindowMs: 10 * 60_000,
  turnsPerMinute: 6,
  turnsPerHourPerIp: 30,
};

/** Tests that aren't about limits, and dev/CI playtests on PGlite (`PGLITE_DEMO_LIMITS=off`). */
export const NO_DEMO_LIMITS: DemoLimitsConfig = {
  ...DEMO_LIMITS,
  sessionsPerIpPerDay: Infinity,
  maxConcurrent: Infinity,
  turnsPerMinute: Infinity,
  turnsPerHourPerIp: Infinity,
};

export const DEMO_LIMITS_CONFIG = Symbol('DEMO_LIMITS_CONFIG');
// Any fixed key: parallel starts queue here, so the IP and concurrency counts can't both pass.
const START_LOCK = 4_710_032;

const tooMany = (error: string, message: string) => new HttpException({ error, message }, 429);

/** Timestamps per key within a sliding window. In memory: one API container (spec §13). */
export class SlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly windowMs: number) {}

  /** Hits of `key` in the window ending at `now`, dropping older ones. */
  count(key: string, now: number): number {
    const kept = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (kept.length) this.hits.set(key, kept);
    else this.hits.delete(key);
    return kept.length;
  }

  add(key: string, now: number): void {
    // Keys of visitors who left would otherwise stay; sweep them now and then.
    if (this.hits.size > 10_000) for (const k of [...this.hits.keys()]) this.count(k, now);
    this.hits.set(key, [...(this.hits.get(key) ?? []), now]);
  }
}

@Injectable()
export class DemoLimits {
  private salt: { day: string; salt: string } | undefined;
  private readonly perMinute = new SlidingWindow(60_000);
  // shortcut: keyed by the IP hash, which changes with the salt at 00:00 UTC, so the hour restarts
  // then (up to 30 more turns once a day); key by the raw IP in memory only if that ever matters.
  private readonly perHour = new SlidingWindow(60 * 60_000);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(DEMO_LIMITS_CONFIG) readonly config: DemoLimitsConfig,
  ) {}

  /**
   * The IP's HMAC under today's salt; the raw IP is never stored or logged. shortcut: the salt is
   * cached per process and a rollover deletes other days' rows, fine for one container (spec §13).
   */
  async ipHash(ip: string): Promise<string> {
    const day = this.now().toISOString().slice(0, 10);
    if (this.salt?.day !== day) {
      await this.db
        .insert(ipSalts)
        .values({ day, salt: randomBytes(32).toString('base64url') })
        .onConflictDoNothing();
      // Only today's row is kept: yesterday's hashes can no longer be linked to an address.
      await this.db.delete(ipSalts).where(ne(ipSalts.day, day));
      const [row] = await this.db.select().from(ipSalts).where(eq(ipSalts.day, day));
      this.salt = { day, salt: row!.salt };
    }
    return createHmac('sha256', this.salt.salt).update(ip).digest('base64url');
  }

  /**
   * Inserts the guest row if this IP has started fewer than 3 sessions today and fewer than 8 are
   * playing, else 429. Under a transaction lock so parallel starts are counted one by one.
   */
  async admit(values: typeof guestSessions.$inferInsert & { ipHash: string }): Promise<string> {
    const { sessionsPerIpPerDay, maxConcurrent, activeWindowMs } = this.config;
    const now = this.now();
    const dayStart = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`select pg_advisory_xact_lock(${START_LOCK})`));
      const [ip] = await tx
        .select({ n: count() })
        .from(guestSessions)
        .where(
          and(eq(guestSessions.ipHash, values.ipHash), gte(guestSessions.createdAt, dayStart)),
        );
      if (ip!.n >= sessionsPerIpPerDay) throw tooMany('daily_limit', DAILY_LIMIT_MESSAGE);
      const [playing] = await tx
        .select({ n: count() })
        .from(guestSessions)
        .where(
          and(
            eq(guestSessions.status, 'active'),
            gt(guestSessions.lastActiveAt, new Date(now.getTime() - activeWindowMs)),
          ),
        );
      if (playing!.n >= maxConcurrent) throw tooMany('busy', DEMO_BUSY_MESSAGE);
      const [row] = await tx
        .insert(guestSessions)
        .values({ ...values, createdAt: now, lastActiveAt: now })
        .returning({ id: guestSessions.id });
      return row!.id;
    });
  }

  /** Counts a turn of `guestId` from `ipHash`, or 429 over 6 a minute or 30 an hour (nothing counted). */
  takeTurn(guestId: string, ipHash: string): void {
    const now = this.now().getTime();
    if (
      this.perMinute.count(guestId, now) >= this.config.turnsPerMinute ||
      this.perHour.count(ipHash, now) >= this.config.turnsPerHourPerIp
    )
      throw tooMany('slow_down', SLOW_DOWN_MESSAGE);
    this.perMinute.add(guestId, now);
    this.perHour.add(ipHash, now);
  }
}
