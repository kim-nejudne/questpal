import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from './db/database.js';
import { DB } from './db/db.module.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  // Never touches the database, so Neon can suspend (spec §13 Monitoring).
  @Get()
  health(): { ok: true } {
    return { ok: true };
  }

  // Only the deploy's smoke test and /admin call this. The error itself is never echoed.
  @Get('db')
  async database(): Promise<{ ok: true; db: true }> {
    try {
      await this.db.execute(sql`select 1`);
      return { ok: true, db: true };
    } catch {
      throw new ServiceUnavailableException({ ok: false, db: false });
    }
  }
}
