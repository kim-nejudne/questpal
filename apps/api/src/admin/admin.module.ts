import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Module,
  Post,
} from '@nestjs/common';
import {
  FLAG_KEYS as SHARED_FLAG_KEYS,
  SetFlag,
  type AdminCapPeriod,
  type AdminOverview,
} from '@questpal/shared';
import { and, count, eq, gte, lt } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  FLAG_KEYS,
  guestSessions,
  safetyFlags,
  SPEND_CATEGORIES,
  type FlagKey,
} from '../db/schema.js';
import { FlagsService } from '../flags/flags.service.js';
import { STRIKES_TO_END } from '../guardrails/redirects.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { CAPS } from '../spend/caps.js';
import { SpendModule } from '../spend/spend.module.js';
import { SpendService } from '../spend/spend.service.js';

// The shared copy (for the web) and the schema's (for drizzle-kit) must name the same switches.
const sameKeys: [typeof FLAG_KEYS, typeof SHARED_FLAG_KEYS] = [SHARED_FLAG_KEYS, FLAG_KEYS];
void sameKeys;

class SetFlagBody extends zodDto(SetFlag) {}

const PERIODS: AdminCapPeriod[] = ['lifetime', 'monthly', 'daily'];

@Injectable()
export class AdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(SpendService) private readonly spend: SpendService,
    @Inject(FlagsService) private readonly flagsService: FlagsService,
  ) {}

  async overview(): Promise<AdminOverview> {
    const now = this.now();
    // The current UTC day, as the daily cap counts it (DECISIONS 37).
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const spend = await Promise.all(
      SPEND_CATEGORIES.map(async (category) => {
        const totals = await this.spend.totals(category);
        const caps = PERIODS.flatMap((period) => {
          const capUsd = CAPS[category][period];
          return capUsd === undefined ? [] : [{ period, spentUsd: totals[period], capUsd }];
        });
        return { category, caps };
      }),
    );
    const [[sessions], [completions], [flagged], flagValues] = await Promise.all([
      this.db.select({ n: count() }).from(guestSessions).where(gte(guestSessions.createdAt, day)),
      // Ended today (last active today) and not by 3 strikes: the story's end or the turn or
      // session cap's closing scene (DECISIONS 59).
      this.db
        .select({ n: count() })
        .from(guestSessions)
        .where(
          and(
            eq(guestSessions.status, 'ended'),
            gte(guestSessions.lastActiveAt, day),
            lt(guestSessions.strikes, STRIKES_TO_END),
          ),
        ),
      this.db.select({ n: count() }).from(safetyFlags).where(gte(safetyFlags.createdAt, day)),
      Promise.all(FLAG_KEYS.map((key) => this.flagsService.isEnabled(key))),
    ]);
    return {
      spend,
      demoToday: { sessions: sessions!.n, completions: completions!.n, flags: flagged!.n },
      flags: Object.fromEntries(FLAG_KEYS.map((key, i) => [key, flagValues[i]!])) as Record<
        FlagKey,
        boolean
      >,
    };
  }
}

/** `/api/admin/*`: AdminGuard (auth module) lets only an admin session through. */
@Controller('admin')
export class AdminDashboardController {
  constructor(
    private readonly admin: AdminService,
    @Inject(FlagsService) private readonly flagsService: FlagsService,
  ) {}

  @Get('overview')
  @Header('Cache-Control', 'private, no-store')
  overview(): Promise<AdminOverview> {
    return this.admin.overview();
  }

  /** Applies at once on this instance; FlagsService alerts on a real change (spec §7.11). */
  @Post('flags')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async setFlag(@Body() body: SetFlagBody): Promise<{ key: FlagKey; value: boolean }> {
    await this.flagsService.set(body.key, body.value);
    return { key: body.key, value: await this.flagsService.isEnabled(body.key) };
  }
}

@Module({
  imports: [SpendModule],
  controllers: [AdminDashboardController],
  providers: [AdminService],
})
export class AdminModule {}
