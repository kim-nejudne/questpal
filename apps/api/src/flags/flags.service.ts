import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq, ne } from 'drizzle-orm';
import { AlertService } from '../alerts/alert.service.js';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { flags, type FlagKey } from '../db/schema.js';

/** A change in /admin (or on another instance) reaches every request within this (spec §9.5). */
export const FLAG_CACHE_MS = 5000;

/** The kill switches (spec §9.5): DB flags, off when the database is created. */
@Injectable()
export class FlagsService {
  private cache?: { at: number; values: Map<string, boolean> };
  private loading?: Promise<Map<string, boolean>>;
  /** Bumped by set(), so a load that started before it never caches the old values. */
  private generation = 0;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(AlertService) private readonly alerts: AlertService,
  ) {}

  /** A missing row counts as off. */
  async isEnabled(key: FlagKey): Promise<boolean> {
    const now = this.now().getTime();
    const values =
      this.cache && now - this.cache.at < FLAG_CACHE_MS ? this.cache.values : await this.load(now);
    return values.get(key) === true;
  }

  /** Sets a switch; alerts (with `why`, if given) when its value actually changed. Returns whether it changed. */
  async set(key: FlagKey, value: boolean, why?: string): Promise<boolean> {
    const changed = await this.db
      .update(flags)
      .set({ value })
      .where(and(eq(flags.key, key), ne(flags.value, value)))
      .returning({ key: flags.key });
    this.cache = undefined;
    this.loading = undefined;
    this.generation++;
    if (changed.length) this.alerts.killSwitch(key, value, why);
    return changed.length > 0;
  }

  // Concurrent requests after expiry share one query.
  private load(now: number): Promise<Map<string, boolean>> {
    const generation = this.generation;
    const loading = (this.loading ??= this.db
      .select()
      .from(flags)
      .then((rows) => {
        const values = new Map(rows.map((r) => [r.key, r.value]));
        if (generation === this.generation) this.cache = { at: now, values };
        return values;
      })
      .finally(() => {
        if (this.loading === loading) this.loading = undefined;
      }));
    return loading;
  }
}

/** Marks a controller or route as needing every named switch on: `@RequireFlags(['demo_enabled'])`. */
export const RequireFlags = Reflector.createDecorator<FlagKey[]>();

/**
 * Global guard: guards run before pipes and handlers, so a paused route refuses before any work.
 * Routes without `@RequireFlags` pass.
 */
@Injectable()
export class FlagGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(FlagsService) private readonly flagsService: FlagsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const keys = this.reflector.getAllAndMerge(RequireFlags, [
      context.getHandler(),
      context.getClass(),
    ]);
    for (const key of keys)
      if (!(await this.flagsService.isEnabled(key)))
        throw new ServiceUnavailableException({ paused: true });
    return true;
  }
}
