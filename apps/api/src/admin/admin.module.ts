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
  Query,
} from '@nestjs/common';
import {
  FLAG_KEYS as SHARED_FLAG_KEYS,
  SetFlag,
  TRACE_LIMIT,
  TraceSearch,
  type AdminCapPeriod,
  type AdminOverview,
  type AdminRunRow,
  type AdminTrace,
} from '@questpal/shared';
import { and, count, desc, eq, gte, inArray, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  FLAG_KEYS,
  generationRuns,
  guestSessions,
  llmCalls,
  playthroughs,
  safetyFlags,
  SPEND_CATEGORIES,
  spendLedger,
  turns,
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
class TraceQuery extends zodDto(TraceSearch) {}

const HOUR_MS = 3_600_000;
const RUN_LIMIT = 20;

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
    const [[sessions], [completions], [flagged], flagValues, cache] = await Promise.all([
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
      this.cacheRate(now),
    ]);
    return {
      spend,
      demoToday: { sessions: sessions!.n, completions: completions!.n, flags: flagged!.n },
      flags: Object.fromEntries(FLAG_KEYS.map((key, i) => [key, flagValues[i]!])) as Record<
        FlagKey,
        boolean
      >,
      cache,
    };
  }

  /** Cache reads over all input tokens, the last hour and day, in one pass over the last day's calls. */
  private async cacheRate(now: Date): Promise<AdminOverview['cache']> {
    const hour = new Date(now.getTime() - HOUR_MS);
    const allIn = sql`${llmCalls.inputTokens} + ${llmCalls.cacheWriteTokens} + ${llmCalls.cacheReadTokens}`;
    const recent = gte(llmCalls.createdAt, hour); // column-mapped: postgres-js rejects a raw Date (B17)
    const [r] = await this.db
      .select({
        dayCalls: count(),
        dayRead: sql<string>`coalesce(sum(${llmCalls.cacheReadTokens}), 0)`,
        dayAll: sql<string>`coalesce(sum(${allIn}), 0)`,
        hourCalls: sql<string>`count(*) filter (where ${recent})`,
        hourRead: sql<string>`coalesce(sum(${llmCalls.cacheReadTokens}) filter (where ${recent}), 0)`,
        hourAll: sql<string>`coalesce(sum(${allIn}) filter (where ${recent}), 0)`,
      })
      .from(llmCalls)
      .where(gte(llmCalls.createdAt, new Date(now.getTime() - 24 * HOUR_MS)));
    const rate = (read: string, all: string) => (Number(all) > 0 ? Number(read) / Number(all) : null); // prettier-ignore
    return [
      { window: '1h', calls: Number(r!.hourCalls), rate: rate(r!.hourRead, r!.hourAll) },
      { window: '24h', calls: r!.dayCalls, rate: rate(r!.dayRead, r!.dayAll) },
    ];
  }

  /** The newest TRACE_LIMIT `llm_calls` rows matching every filter given (spec §7.11 trace search). */
  async traces(q: TraceSearch): Promise<AdminTrace[]> {
    const where: SQL[] = [];
    if (q.turn) where.push(eq(llmCalls.turnId, q.turn));
    if (q.category) where.push(eq(llmCalls.category, q.category));
    if (q.error) where.push(q.error === 'any' ? isNotNull(llmCalls.error) : eq(llmCalls.error, q.error)); // prettier-ignore
    if (q.session) {
      // A guest session or a playthrough: its turns' calls, plus a demo session's calls with no turn
      // (a blocked input's classifier), which only the ledger's session id links.
      const ofTurns = this.db
        .select({ id: turns.id })
        .from(turns)
        .innerJoin(playthroughs, eq(playthroughs.id, turns.playthroughId))
        .where(or(eq(playthroughs.id, q.session), eq(playthroughs.guestSessionId, q.session)));
      const ofLedger = this.db
        .select({ id: spendLedger.llmCallId })
        .from(spendLedger)
        .where(and(eq(spendLedger.sessionId, q.session), isNotNull(spendLedger.llmCallId)));
      where.push(or(inArray(llmCalls.turnId, ofTurns), inArray(llmCalls.id, ofLedger))!);
    }
    const rows = await this.db
      .select()
      .from(llmCalls)
      .where(and(...where))
      .orderBy(desc(llmCalls.createdAt), desc(llmCalls.id))
      .limit(TRACE_LIMIT);
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      category: r.category,
      purpose: r.purpose,
      model: r.model,
      turnId: r.turnId,
      generationRunId: r.generationRunId,
      evalRunId: r.evalRunId,
      inputTokens: r.inputTokens,
      cacheWriteTokens: r.cacheWriteTokens,
      cacheReadTokens: r.cacheReadTokens,
      outputTokens: r.outputTokens,
      costUsd: r.costUsd,
      ttftMs: r.ttftMs,
      totalMs: r.totalMs,
      stopReason: r.stopReason,
      error: r.error,
      // Names only: arguments are model text that may name a family's kids (DECISIONS 98).
      tools: ((r.toolCalls as { name: string }[] | null) ?? []).map((c) => c.name),
      rejections: ((r.rejections as AdminTrace['rejections'] | null) ?? []).map(
        ({ tool, code }) => ({ tool, code }),
      ),
      verdicts: ((r.guardrailVerdicts as AdminTrace['verdicts'] | null) ?? []).map(
        ({ stage, verdict }) => ({ stage, verdict }),
      ),
      retrievedFacts: r.retrievedFactIds?.length ?? 0,
    }));
  }

  /** The newest RUN_LIMIT generation runs: status, cost and the last step's error code. */
  async runs(): Promise<AdminRunRow[]> {
    const rows = await this.db
      .select({
        id: generationRuns.id,
        category: generationRuns.category,
        status: generationRuns.status,
        costUsd: generationRuns.costUsd,
        createdAt: generationRuns.createdAt,
        finishedAt: generationRuns.finishedAt,
        steps: generationRuns.steps,
      })
      .from(generationRuns)
      .orderBy(desc(generationRuns.createdAt), desc(generationRuns.id))
      .limit(RUN_LIMIT);
    return rows.map(({ steps, createdAt, finishedAt, ...r }) => ({
      ...r,
      createdAt: createdAt.toISOString(),
      finishedAt: finishedAt?.toISOString() ?? null,
      steps: steps.length,
      error: steps.at(-1)?.error ?? null,
    }));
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

  @Get('traces')
  @Header('Cache-Control', 'private, no-store')
  traces(@Query() query: TraceQuery): Promise<AdminTrace[]> {
    return this.admin.traces(query);
  }

  @Get('generation-runs')
  @Header('Cache-Control', 'private, no-store')
  runs(): Promise<AdminRunRow[]> {
    return this.admin.runs();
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
