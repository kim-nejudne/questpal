// `/workshop` (F50, spec §4.1, §7.7): the generation traces of the approved library one-shots, for
// everyone. A whitelist of public fields: the title, the public summary and each step's numbers and
// codes, never `dmOnly` text, the admin's idea, a call id or a monster's numbers. DECISIONS 72.
import { Controller, Get, Header, Inject, Injectable } from '@nestjs/common';
import type { Campaign, GenerationStep, WorkshopData, WorkshopStep } from '@questpal/shared';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, generationRuns } from '../db/schema.js';

/** Public and unthrottled, so the database answers at most once a minute per instance (as /lab). */
export const WORKSHOP_TTL_MS = 60_000;
// shortcut: the newest 20 only; the $3 reserve makes a few dozen at most. Page it if that changes.
export const WORKSHOP_MAX = 20;

/**
 * Named fields only, so a field added to the trace later stays private until it is listed here. A
 * patch keeps `replace /path`; any other fix keeps only its path, since a code fix's `12→8` are a
 * monster's stats.
 */
export function publicStep(s: GenerationStep): WorkshopStep {
  const { step, status, model, inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens } = s;
  const { costUsd, latencyMs, error, verdict, issues, fixes, scores } = s;
  return {
    step,
    status,
    inputTokens,
    cacheWriteTokens,
    cacheReadTokens,
    outputTokens,
    costUsd,
    latencyMs,
    ...(model !== undefined && { model }),
    ...(error !== undefined && { error }),
    ...(verdict !== undefined && { verdict }),
    ...(issues && { issues: [...issues] }),
    ...(fixes && {
      fixes: fixes.map((f) => (/^(add|remove|replace) \//.test(f) ? f : f.split(' ')[0]!)),
    }),
    ...(scores && { scores: { themeFit: scores.themeFit, ageFit: scores.ageFit } }),
  };
}

@Injectable()
export class WorkshopService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  private cached?: { at: number; data: Promise<WorkshopData> };

  data(): Promise<WorkshopData> {
    const now = this.now().getTime();
    if (!this.cached || now - this.cached.at >= WORKSHOP_TTL_MS) {
      const data = this.load();
      this.cached = { at: now, data };
      data.catch(() => this.cached?.data === data && (this.cached = undefined));
    }
    return this.cached.data;
  }

  private async load(): Promise<WorkshopData> {
    const rows = await this.db
      .select({
        title: campaigns.title,
        json: campaignVersions.json,
        approvedAt: campaignVersions.approvedAt,
        steps: generationRuns.steps,
        costUsd: generationRuns.costUsd,
      })
      .from(generationRuns)
      .innerJoin(campaignVersions, eq(campaignVersions.id, generationRuns.campaignVersionId))
      .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
      .where(
        and(
          isNull(campaigns.familyId),
          isNull(generationRuns.familyId),
          eq(campaigns.status, 'approved'),
          isNotNull(campaignVersions.approvedAt),
        ),
      )
      .orderBy(desc(campaignVersions.approvedAt))
      .limit(WORKSHOP_MAX);
    return {
      campaigns: rows.map((r) => {
        const { meta } = r.json as Campaign; // validated by L4 and parsed again on approval
        return {
          title: r.title,
          themeId: meta.themeId,
          ageRange: { min: meta.ageRange.min, max: meta.ageRange.max },
          length: meta.length,
          tone: meta.tone,
          summary: meta.summary.public,
          approvedAt: r.approvedAt!.toISOString(),
          costUsd: r.costUsd,
          steps: r.steps.map(publicStep),
        };
      }),
    };
  }
}

@Controller('workshop')
export class WorkshopController {
  constructor(@Inject(WorkshopService) private readonly workshop: WorkshopService) {}

  /** Public and the same for everyone, so a shared cache may keep it a minute. */
  @Get()
  @Header('Cache-Control', 'public, max-age=60')
  data(): Promise<WorkshopData> {
    return this.workshop.data();
  }
}
