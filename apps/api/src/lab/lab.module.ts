// `/lab` (spec §4.1, §8): eval scores, spend per category and the live cache hit rate, for everyone.
// Aggregates only: no transcript, no model text, no cost per visitor or session. DECISIONS 66.
import { Controller, Get, Header, Inject, Injectable, Module } from '@nestjs/common';
import {
  EVAL_METRICS,
  MEASUREMENT_IDS,
  measurementOf,
  type EvalMetric,
  type EvalScore,
  type LabData,
  type LabMeasurement,
  type LabVersion,
} from '@questpal/shared';
import { and, count, desc, eq, gte, sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { evalRuns, llmCalls, SPEND_CATEGORIES } from '../db/schema.js';
import { CAPS } from '../spend/caps.js';
import { SpendModule } from '../spend/spend.module.js';
import { SpendService } from '../spend/spend.service.js';

export const CACHE_DAYS = 7;
/** The page is public and unthrottled, so the database answers at most once a minute per instance. */
export const LAB_TTL_MS = 60_000;

@Injectable()
export class LabService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(SpendService) private readonly spend: SpendService,
  ) {}

  private cached?: { at: number; data: Promise<LabData> };

  data(): Promise<LabData> {
    const now = this.now().getTime();
    if (!this.cached || now - this.cached.at >= LAB_TTL_MS) {
      const data = this.load();
      this.cached = { at: now, data };
      // A failed read isn't kept: the next request tries again.
      data.catch(() => this.cached?.data === data && (this.cached = undefined));
    }
    return this.cached.data;
  }

  private async load(): Promise<LabData> {
    const since = new Date(this.now().getTime() - CACHE_DAYS * 86_400_000);
    const [runs, [cache], spend] = await Promise.all([
      // shortcut: reads every run; the $19 testing budget keeps it to a few hundred rows.
      this.db
        .select({
          suite: evalRuns.suite,
          model: evalRuns.model,
          promptHash: evalRuns.promptHash,
          scores: evalRuns.scores,
          costUsd: evalRuns.costUsd,
          gitSha: evalRuns.gitSha,
          measures: evalRuns.measures,
          createdAt: evalRuns.createdAt,
        })
        .from(evalRuns)
        .orderBy(desc(evalRuns.createdAt)),
      this.db
        .select({
          calls: count(),
          read: sql`coalesce(sum(${llmCalls.cacheReadTokens}), 0)`.mapWith(Number),
          input: sql`coalesce(sum(${llmCalls.inputTokens} + ${llmCalls.cacheReadTokens} + ${llmCalls.cacheWriteTokens}), 0)`.mapWith(Number), // prettier-ignore
        })
        .from(llmCalls)
        .where(and(eq(llmCalls.purpose, 'dm'), gte(llmCalls.createdAt, since))),
      Promise.all(SPEND_CATEGORIES.map((c) => this.spend.totals(c))),
    ]);

    // Runs arrive newest first, so the first row of each prompt hash is that version's newest.
    const suites = new Map<string, LabData['suites'][number]>();
    const versions = new Map<string, LabVersion>();
    const measured = new Map<string, LabMeasurement>();
    let testingUsd = 0;
    for (const r of runs) {
      testingUsd += r.costUsd;
      // §8's rows have their own section: the newest run of each.
      const id = measurementOf(r.suite);
      if (id || r.measures) {
        if (id && r.measures && !measured.has(id))
          measured.set(id, { id, model: r.model, promptHash: r.promptHash, ranAt: r.createdAt.toISOString(), costUsd: r.costUsd, gitSha: r.gitSha, measures: r.measures }); // prettier-ignore
        continue;
      }
      const suiteKey = `${r.suite} ${r.model}`;
      const versionKey = `${suiteKey} ${r.promptHash}`;
      const seen = versions.get(versionKey);
      if (seen) {
        seen.runs++;
        continue;
      }
      const version: LabVersion = {
        promptHash: r.promptHash,
        runs: 1,
        lastRunAt: r.createdAt.toISOString(),
        costUsd: r.costUsd,
        gitSha: r.gitSha,
        // A metric renamed or dropped since the run was posted has no label or threshold to show.
        scores: Object.fromEntries(
          Object.entries(r.scores).filter(([m]) => m in EVAL_METRICS),
        ) as Partial<Record<EvalMetric, EvalScore>>,
      };
      versions.set(versionKey, version);
      if (!suites.has(suiteKey)) suites.set(suiteKey, { suite: r.suite, model: r.model, versions: [] }); // prettier-ignore
      suites.get(suiteKey)!.versions.push(version);
    }

    return {
      suites: [...suites.values()].sort(
        (a, b) => a.suite.localeCompare(b.suite) || a.model.localeCompare(b.model),
      ),
      measurements: MEASUREMENT_IDS.flatMap((id) => measured.get(id) ?? []),
      // Eval runs execute in CI against their own database, so testing spend is the eval ledger,
      // the number the runner checks before a paid run (DECISIONS 62).
      spend: SPEND_CATEGORIES.map((category, i) => ({
        category,
        spentUsd: category === 'testing' ? testingUsd : spend[i]!.lifetime,
        capUsd: CAPS[category].lifetime,
      })),
      cache: {
        days: CACHE_DAYS,
        calls: cache!.calls,
        hitRate: cache!.input > 0 ? cache!.read / cache!.input : null,
      },
    };
  }
}

@Controller('lab')
export class LabController {
  constructor(@Inject(LabService) private readonly lab: LabService) {}

  /** Public and the same for everyone, so a shared cache may keep it a minute. */
  @Get()
  @Header('Cache-Control', 'public, max-age=60')
  data(): Promise<LabData> {
    return this.lab.data();
  }
}

@Module({ imports: [SpendModule], controllers: [LabController], providers: [LabService] })
export class LabModule {}
