// `/family/generate` (F72, spec §4.4, §7.7): a parent makes a campaign on the family budget. The
// request waits for the input gate, then the run goes on in the background: the page follows it as
// phases, and an ntfy alert says when it is done. FamilyGuard covers `/api/family/*`; the family id
// comes from it, and a run id from the URL is always matched with that family. DECISIONS 92.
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
} from '@nestjs/common';
import {
  GenerationInputs,
  generationPhases,
  type FamilyGenerationRun,
  type FamilyGenerationStart,
  type GenerationOutcome,
} from '@questpal/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AlertService } from '../alerts/alert.service.js';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, generationRuns } from '../db/schema.js';
import { FamilyId } from '../family/family.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { GenerationService, type GenerationOptions, type PartBase } from './generation.service.js';

class GenerateBody extends zodDto(GenerationInputs) {}

export const GENERATION_RUNNING = 'generation_running';
/**
 * A run still `running` this long after it began was lost (an API restart drops the background job):
 * shown as failed, so a page never waits on it. Real runs take minutes.
 */
export const STALE_RUN_MS = 20 * 60_000;
type Started = FamilyGenerationStart | { status: 'busy'; runId: string | null };
const capped = (error?: string) => error?.startsWith('capped:') ?? false;

@Injectable()
export class FamilyGenerationService {
  private readonly logger = new Logger('FamilyGeneration');
  /**
   * One run at a time per family (a double-click or a second tab), keyed by family: its run id once
   * the row exists. shortcut: in memory, as one API container serves every family (like TableHub).
   */
  private readonly running = new Map<string, string | null>();

  constructor(
    @Inject(GenerationService) private readonly generation: GenerationService,
    @Inject(AlertService) private readonly alerts: AlertService,
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  /** Answers once the gate has passed (`running`) or the run ended before it; `busy` while one runs. */
  start(familyId: string, inputs: GenerationInputs): Promise<Started> {
    return this.launch(familyId, true, (hooks) =>
      this.generation.run(inputs, { category: 'family', familyId, ...hooks }),
    );
  }

  /**
   * A part regeneration (F73, H6): answers `running` as soon as its run exists (there is no gate), or
   * `paused`. It shares the one-run-per-family slot, and sends no alert: the parent is watching.
   */
  startPart(familyId: string, base: PartBase): Promise<Started> {
    return this.launch(familyId, false, (hooks) =>
      this.generation.regenerate(base, { category: 'family', familyId, ...hooks }),
    );
  }

  private launch(
    familyId: string,
    gated: boolean,
    go: (hooks: Pick<GenerationOptions, 'onRun' | 'onStep'>) => Promise<GenerationOutcome>,
  ): Promise<Started> {
    if (this.running.has(familyId))
      return Promise.resolve({ status: 'busy', runId: this.running.get(familyId) ?? null });
    this.running.set(familyId, null);
    let answer!: (a: FamilyGenerationStart) => void;
    const answered = new Promise<FamilyGenerationStart>((resolve) => (answer = resolve));
    let runId: string | null = null;
    let background = false;
    let alerted = false;
    const alert = (ready: boolean) => {
      if (!gated || !background || alerted) return; // a run that never left the gate: the page has the answer
      alerted = true;
      this.alerts.generationDone(ready);
    };
    void (async () => {
      try {
        const outcome = await go({
          onRun: (id) => {
            runId = id;
            this.running.set(familyId, id);
            if (gated) return;
            background = true;
            answer({ status: 'running', runId: id });
          },
          onStep: (s) => {
            if (!gated || s.step !== 'gate' || (s.status !== 'ok' && s.status !== 'skipped'))
              return;
            background = true;
            answer({ status: 'running', runId: runId! });
          },
        });
        alert(outcome.status === 'stored');
        answer(await this.answer(familyId, outcome));
      } catch (err) {
        // The name only: never the family's words or the model's.
        this.logger.warn(`Family generation failed: ${(err as Error).name}`);
        if (runId)
          await this.db
            .update(generationRuns)
            .set({ status: 'failed', finishedAt: this.now() })
            .where(
              and(
                eq(generationRuns.id, runId),
                inArray(generationRuns.status, ['running', 'expanded']),
              ),
            ) // prettier-ignore
            .catch(() => {});
        alert(false);
        answer({ status: 'failed', budget: false });
      } finally {
        this.running.delete(familyId);
      }
    })();
    return answered;
  }

  private async answer(familyId: string, o: GenerationOutcome): Promise<FamilyGenerationStart> {
    switch (o.status) {
      case 'duplicate': {
        const [c] = await this.db
          .select({ title: sql<string>`${campaignVersions.json} -> 'meta' ->> 'title'` })
          .from(campaignVersions)
          .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
          .where(and(eq(campaignVersions.id, o.versionId), eq(campaigns.familyId, familyId)));
        return { status: 'duplicate', campaignId: o.campaignId, title: c?.title ?? '' };
      }
      case 'rejected':
        return { status: 'rejected' };
      case 'paused':
        return { status: 'paused' };
      case 'failed':
        return { status: 'failed', budget: capped(o.error) };
      case 'stored': // only after the gate, so the page already has `running`
        return { status: 'running', runId: o.runId };
    }
  }

  /** The family's own run as phases; another family's is null. */
  async run(familyId: string, id: string): Promise<FamilyGenerationRun | null> {
    const [row] = await this.db
      .select({
        status: generationRuns.status,
        steps: generationRuns.steps,
        createdAt: generationRuns.createdAt,
        campaignId: campaignVersions.campaignId,
      })
      .from(generationRuns)
      .leftJoin(campaignVersions, eq(campaignVersions.id, generationRuns.campaignVersionId))
      .where(and(eq(generationRuns.id, id), eq(generationRuns.familyId, familyId)));
    if (!row) return null;
    const lost = this.now().getTime() - row.createdAt.getTime() > STALE_RUN_MS;
    const status =
      row.status === 'running' || row.status === 'expanded' ? (lost ? 'failed' : 'running') : row.status; // prettier-ignore
    return {
      status,
      phases: generationPhases(row.steps, status),
      budget: capped(row.steps.at(-1)?.error),
      campaignId: status === 'stored' ? (row.campaignId ?? null) : null,
      scores:
        status === 'stored' ? (row.steps.findLast((s) => s.step === 'review')?.scores ?? null) : null, // prettier-ignore
    };
  }
}

@Controller('family')
export class FamilyGenerationController {
  constructor(@Inject(FamilyGenerationService) private readonly service: FamilyGenerationService) {}

  /** 200 with how it started; 409 `generation_running` (with the run's id) while one is going. */
  @Post('generate')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async generate(
    @FamilyId() familyId: string,
    @Body() body: GenerateBody,
  ): Promise<FamilyGenerationStart> {
    const r = await this.service.start(familyId, body);
    if (r.status === 'busy') throw new ConflictException({ error: GENERATION_RUNNING, runId: r.runId }); // prettier-ignore
    return r;
  }

  @Get('generation-runs/:id')
  @Header('Cache-Control', 'private, no-store')
  async run(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<FamilyGenerationRun> {
    const found = await this.service.run(familyId, id);
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }
}
