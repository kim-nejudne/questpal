// `/admin/generate` (F49, spec §7.7, §9.1): Kim generates library one-shots from the reserve key,
// watches each step over SSE, reads the result with every spoiler, approves it and exports its JSON.
// Under `/api/admin`, so F36's AdminGuard lets only an admin in. DECISIONS 71.
import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  Campaign,
  DEMO_THEME_SLUGS,
  GenerationInputs,
  ThemeId,
  type AdminApproval,
  type AdminCampaignView,
  type AdminGenerationRun,
  type GenerationEvent,
} from '@questpal/shared';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, generationRuns } from '../db/schema.js';
import { SSE_HEARTBEAT_MS } from '../demo/demo.controller.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { GenerationService } from './generation.service.js';

class GenerateBody extends zodDto(GenerationInputs) {}

type SseResponse = {
  headersSent: boolean;
  writableEnded: boolean;
  destroyed: boolean;
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
};
type AdminResponse = { locals: { admin?: { id: string } } };

@Injectable()
export class AdminGenerationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  async run(id: string): Promise<AdminGenerationRun | null> {
    const [row] = await this.db
      .select({
        status: generationRuns.status,
        steps: generationRuns.steps,
        costUsd: generationRuns.costUsd,
        campaignId: campaignVersions.campaignId,
      })
      .from(generationRuns)
      .leftJoin(campaignVersions, eq(campaignVersions.id, generationRuns.campaignVersionId))
      // The library's runs only: a family's runs are that family's (CLAUDE.md, families are isolated).
      .where(and(eq(generationRuns.id, id), isNull(generationRuns.familyId)));
    return row ? { ...row, campaignId: row.campaignId ?? null } : null;
  }

  /** The newest version of a library campaign, with the scores and cost of the run that made it. */
  async campaign(id: string): Promise<AdminCampaignView | null> {
    const [row] = await this.db
      .select({
        campaignId: campaigns.id,
        versionId: campaignVersions.id,
        status: campaigns.status,
        slug: campaigns.slug,
        json: campaignVersions.json,
      })
      .from(campaigns)
      .innerJoin(campaignVersions, eq(campaignVersions.campaignId, campaigns.id))
      .where(and(eq(campaigns.id, id), isNull(campaigns.familyId)))
      .orderBy(desc(campaignVersions.version))
      .limit(1);
    if (!row) return null;
    const [run] = await this.db
      .select({ steps: generationRuns.steps, costUsd: generationRuns.costUsd })
      .from(generationRuns)
      .where(eq(generationRuns.campaignVersionId, row.versionId))
      .limit(1);
    const scores = run?.steps.findLast((s) => s.step === 'review')?.scores ?? null;
    const { json, ...rest } = row;
    return { ...rest, campaign: Campaign.parse(json), scores, costUsd: run?.costUsd ?? null };
  }

  /**
   * Approves a draft library campaign's newest version. A demo theme's campaign takes its demo slug
   * (from whichever campaign held it) and `meta.id`, so `/demo` offers it and its export seeds as it.
   */
  async approve(id: string, adminId: string): Promise<AdminApproval | null> {
    return this.db.transaction(async (tx) => {
      const [c] = await tx
        .select({ status: campaigns.status, slug: campaigns.slug, themeId: campaigns.themeId })
        .from(campaigns)
        .where(and(eq(campaigns.id, id), isNull(campaigns.familyId)))
        .for('update');
      if (!c) return null;
      if (c.status !== 'draft') throw new ConflictException({ error: 'not_draft' });
      const [v] = await tx
        .select({ id: campaignVersions.id, json: campaignVersions.json })
        .from(campaignVersions)
        .where(eq(campaignVersions.campaignId, id))
        .orderBy(desc(campaignVersions.version))
        .limit(1);
      if (!v) return null;
      const theme = ThemeId.safeParse(c.themeId);
      const slug = (theme.success && DEMO_THEME_SLUGS[theme.data]) || c.slug;
      if (slug !== c.slug)
        await tx
          .update(campaigns)
          .set({ slug: null })
          .where(and(eq(campaigns.slug, slug!), ne(campaigns.id, id)));
      const at = this.now();
      const campaign = Campaign.parse(v.json);
      // `approvedBy` in the JSON is a role, not a person: the export is committed to a public repo.
      const json: Campaign = {
        ...campaign,
        meta: {
          ...campaign.meta,
          ...(slug && { id: slug }),
          approval: { approvedBy: 'admin', approvedAt: at.toISOString() },
        },
      };
      await tx
        .update(campaignVersions)
        .set({ json, approvedBy: adminId, approvedAt: at })
        .where(eq(campaignVersions.id, v.id));
      await tx.update(campaigns).set({ status: 'approved', slug }).where(eq(campaigns.id, id));
      return { status: 'approved' as const, slug };
    });
  }
}

@Controller('admin')
export class AdminGenerationController {
  private readonly logger = new Logger('AdminGeneration');

  constructor(
    @Inject(GenerationService) private readonly generation: GenerationService,
    @Inject(AdminGenerationService) private readonly admin: AdminGenerationService,
  ) {}

  /**
   * Runs the pipeline on the reserve key ($3 sub-cap) and streams it. A page that leaves doesn't
   * stop the run: its spend is real, and it ends stored or failed as usual.
   */
  @Post('generate')
  async generate(@Body() body: GenerateBody, @Res() res: SseResponse): Promise<void> {
    let id = 0;
    const write = (chunk: string) => {
      if (!res.writableEnded && !res.destroyed) res.write(chunk);
    };
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const heartbeat = setInterval(() => write(': heartbeat\n\n'), SSE_HEARTBEAT_MS);
    const emit = (event: GenerationEvent) =>
      write(`id: ${++id}\ndata: ${JSON.stringify(event)}\n\n`);
    try {
      const outcome = await this.generation.run(body, {
        category: 'reserve',
        onRun: (runId) => emit({ type: 'run', runId }),
        onStep: (step) => emit({ type: 'step', step }),
      });
      if (outcome.status === 'stored') {
        const { campaign: _, ...rest } = outcome;
        emit({ type: 'done', outcome: rest });
      } else emit({ type: 'done', outcome });
    } catch (err) {
      this.logger.warn(`Generation failed mid-stream: ${(err as Error).name}`);
      emit({ type: 'error', error: 'server' });
    } finally {
      clearInterval(heartbeat);
    }
    res.end();
  }

  @Get('generation-runs/:id')
  @Header('Cache-Control', 'private, no-store')
  async run(@Param('id', ParseUUIDPipe) id: string): Promise<AdminGenerationRun> {
    const found = await this.admin.run(id);
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }

  @Get('campaigns/:id')
  @Header('Cache-Control', 'private, no-store')
  async campaign(@Param('id', ParseUUIDPipe) id: string): Promise<AdminCampaignView> {
    const found = await this.admin.campaign(id);
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }

  @Post('campaigns/:id/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: AdminResponse,
  ): Promise<AdminApproval> {
    const done = await this.admin.approve(id, res.locals.admin!.id);
    if (!done) throw new NotFoundException({ error: 'not_found' });
    return done;
  }
}
