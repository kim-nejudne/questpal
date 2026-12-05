// Campaign generation, spec §7.7 L1–L3 (D22): input gate (Haiku), outline (Opus, structured) and
// expansion (Opus, structured, cached prefix). Validation, balance and repair (L4–L6) are F47; review
// and storage (L7–L8) are F48. Every step is traced in `generation_runs.steps`. DECISIONS 68.
import { Inject, Injectable } from '@nestjs/common';
import { GenerationOutline, loadPrompt } from '@questpal/prompts';
import {
  Campaign,
  GenerationInputs,
  MODELS,
  type GenerationStep,
  type ModelId,
} from '@questpal/shared';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, generationRuns } from '../db/schema.js';
import { FlagsService } from '../flags/flags.service.js';
import { codeCheck } from '../guardrails/code-layer.js';
import { parseVerdict } from '../guardrails/input-guard.js';
import { LlmService, type LlmRequest, type LlmResult } from '../llm/llm.service.js';
import {
  CAMPAIGN_FORMAT,
  EXPANSION_MAX_TOKENS,
  expansionMessage,
  fixMeta,
  gateText,
  inputHash,
  OUTLINE_FORMAT,
  OUTLINE_MAX_TOKENS,
  outlineMessage,
  systemBlocks,
} from './request.js';

export interface GenerationOptions {
  /** `reserve`: admin generation of library one-shots ($3 sub-cap); `family`: a family's own. */
  category: 'reserve' | 'family';
  /** From the parent session, never the body; null or absent for the library. */
  familyId?: string | null;
}

export type GenerationOutcome =
  /** Same inputs as a campaign this family (or the library) already has (§4.4, H8): no run, no call. */
  | { status: 'duplicate'; campaignId: string; versionId: string }
  /** `generation_enabled` (and `family_enabled` for a family) is off: nothing more is called. */
  | { status: 'paused'; runId?: string }
  | { status: 'rejected'; runId: string; verdict: string }
  | { status: 'failed'; runId: string; step: GenerationStep['step']; error: string }
  /** `draft` is the parsed JSON; `campaign` is it parsed as a Campaign, or null for L4 to repair. */
  | { status: 'expanded'; runId: string; draft: unknown; campaign: Campaign | null };

const EMPTY = { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 };

@Injectable()
export class GenerationService {
  constructor(
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(DB) private readonly db: Db,
    @Inject(FlagsService) private readonly flags: FlagsService,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  async run(raw: GenerationInputs, opts: GenerationOptions): Promise<GenerationOutcome> {
    const inputs = GenerationInputs.parse(raw);
    const familyId = opts.familyId ?? null;
    // A caller bug, not a user error: family spend and scoping need the session's family, the library none.
    if ((opts.category === 'family') !== (familyId !== null))
      throw new Error('family generation needs a familyId; reserve generation takes none');
    if (!(await this.enabled(opts))) return { status: 'paused' };

    const hash = inputHash(inputs);
    const existing = await this.existing(hash, familyId);
    if (existing) return { status: 'duplicate', ...existing };

    // The free text (and its hash) is stored only once the gate has passed it (§7.11, §10.1).
    const { customTheme: _t, idea: _i, ...choices } = inputs;
    const [row] = await this.db
      .insert(generationRuns)
      .values({ familyId, category: opts.category, inputs: choices })
      .returning({ id: generationRuns.id });
    const run = new Run(row!.id, this.db, this.now);
    const checked = { inputs, inputHash: hash };

    // L1: the free text only (§7.10: buttons skip the classifier); code layer first, then Haiku.
    const text = gateText(inputs);
    if (!text)
      await run.step(
        { step: 'gate', status: 'skipped', ...EMPTY, costUsd: 0, latencyMs: 0 },
        checked,
      );
    else {
      const hit = [inputs.customTheme, inputs.idea].map((t) => t && codeCheck(t)).find(Boolean);
      if (hit) return run.reject(hit.verdict, `code:${hit.rule}`);
      const r = await this.call(run, 'gate', opts, {
        purpose: 'classifier',
        model: MODELS.haiku,
        system: [{ text: loadPrompt('generation-gate').text }],
        messages: [{ role: 'user', content: text }],
        promptHash: loadPrompt('generation-gate').hash,
        scenario: 'generation-gate',
      });
      if ('outcome' in r) return r.outcome;
      const verdict = parseVerdict(r.result.text) ?? 'unparsed';
      await this.llm.annotate(r.result.id, {
        guardrailVerdicts: [{ stage: 'generation', verdict }],
      });
      if (verdict !== 'ok') return run.reject(verdict, undefined, r.trace);
      await run.step({ ...r.trace, status: 'ok', verdict }, checked);
    }

    // L2: the outline.
    const generation = loadPrompt('generation');
    const o = await this.call(run, 'outline', opts, {
      purpose: 'generation',
      model: MODELS.opus,
      system: systemBlocks(inputs, 'outline'),
      messages: [{ role: 'user', content: outlineMessage(inputs) }],
      format: OUTLINE_FORMAT,
      maxTokens: OUTLINE_MAX_TOKENS,
      promptHash: generation.hash,
      scenario: 'generation',
    });
    if ('outcome' in o) return o.outcome;
    const outlineJson = json(o.result);
    const outline = GenerationOutline.safeParse(outlineJson.value);
    if (!outline.success)
      return run.fail(
        { ...o.trace, issues: outlineJson.ok ? paths(outline.error) : undefined },
        outlineJson.ok ? 'schema' : outlineJson.error,
      );
    await run.step({ ...o.trace, status: 'ok' }, { outline: outline.data });

    // L3: the expansion, with the cached prefix (format spec + theme + Dragonfall).
    const e = await this.call(run, 'expansion', opts, {
      purpose: 'generation',
      model: MODELS.opus,
      system: systemBlocks(inputs, 'expansion'),
      messages: [{ role: 'user', content: expansionMessage(inputs, outline.data) }],
      format: CAMPAIGN_FORMAT,
      maxTokens: EXPANSION_MAX_TOKENS,
      promptHash: generation.hash,
      scenario: 'generation-expand',
    });
    if ('outcome' in e) return e.outcome;
    const draftJson = json(e.result);
    if (!draftJson.ok) return run.fail(e.trace, draftJson.error);
    const draft = fixMeta(draftJson.value, inputs, run.id);
    const campaign = Campaign.safeParse(draft);
    await run.step(
      { ...e.trace, status: 'ok', ...(!campaign.success && { issues: paths(campaign.error) }) },
      { draft, status: 'expanded', finishedAt: this.now() },
    );
    return {
      status: 'expanded',
      runId: run.id,
      draft,
      campaign: campaign.success ? campaign.data : null,
    };
  }

  private async enabled(opts: GenerationOptions): Promise<boolean> {
    return (
      (await this.flags.isEnabled('generation_enabled')) &&
      (opts.category !== 'family' || (await this.flags.isEnabled('family_enabled')))
    );
  }

  /** The newest non-archived version from the same inputs, in the same family or the library. */
  private async existing(hash: string, familyId: string | null) {
    const [hit] = await this.db
      .select({ campaignId: campaigns.id, versionId: campaignVersions.id })
      .from(campaignVersions)
      .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
      .where(
        and(
          eq(campaignVersions.inputHash, hash),
          familyId === null ? isNull(campaigns.familyId) : eq(campaigns.familyId, familyId),
          ne(campaigns.status, 'archived'),
        ),
      )
      .orderBy(desc(campaignVersions.createdAt))
      .limit(1);
    return hit;
  }

  /** One traced call. A kill switch flipped mid-run stops before the next call (§9.5). */
  private async call(
    run: Run,
    step: GenerationStep['step'],
    opts: GenerationOptions,
    req: Omit<LlmRequest, 'category' | 'generationRunId'>,
  ): Promise<
    | { result: Extract<LlmResult, { ok: true }>; trace: GenerationStep }
    | { outcome: GenerationOutcome }
  > {
    if (!(await this.enabled(opts))) return { outcome: await run.pause() };
    const started = performance.now();
    const r = await this.llm.call({ ...req, category: opts.category, generationRunId: run.id });
    const latencyMs = Math.round(performance.now() - started);
    if (!r.ok) {
      const error =
        r.reason === 'capped' ? `capped:${r.cap}` : r.reason === 'error' ? r.error : r.reason;
      const trace: GenerationStep = {
        step,
        status: 'failed',
        ...(r.reason === 'error' && { llmCallId: r.id }),
        model: req.model,
        ...EMPTY,
        costUsd: 0,
        latencyMs,
      };
      return { outcome: await run.fail(trace, error) };
    }
    const trace: GenerationStep = {
      step,
      status: 'ok',
      llmCallId: r.id,
      model: r.model satisfies ModelId,
      inputTokens: r.usage.input_tokens,
      cacheWriteTokens: r.usage.cache_creation_input_tokens ?? 0,
      cacheReadTokens: r.usage.cache_read_input_tokens ?? 0,
      outputTokens: r.usage.output_tokens,
      costUsd: r.costUsd,
      latencyMs,
    };
    return { result: r, trace };
  }
}

/** A run's row: steps are appended as they finish, so progress can be read while it runs. */
class Run {
  private readonly steps: GenerationStep[] = [];
  constructor(
    readonly id: string,
    private readonly db: Db,
    private readonly now: Clock,
  ) {}

  async step(
    s: GenerationStep,
    set: Partial<typeof generationRuns.$inferInsert> = {},
  ): Promise<void> {
    this.steps.push(s);
    await this.db
      .update(generationRuns)
      .set({ ...set, steps: this.steps, costUsd: this.steps.reduce((t, x) => t + x.costUsd, 0) })
      .where(eq(generationRuns.id, this.id));
  }

  async fail(
    s: GenerationStep,
    error: string,
  ): Promise<Extract<GenerationOutcome, { status: 'failed' }>> {
    await this.step(
      { ...s, status: 'failed', error },
      { status: 'failed', finishedAt: this.now() },
    );
    return { status: 'failed', runId: this.id, step: s.step, error };
  }

  async pause(): Promise<Extract<GenerationOutcome, { status: 'paused' }>> {
    await this.db
      .update(generationRuns)
      .set({ status: 'paused', finishedAt: this.now() })
      .where(eq(generationRuns.id, this.id));
    return { status: 'paused', runId: this.id };
  }

  /** A blocked request keeps only its verdict: its free text and hash were never stored. */
  async reject(
    verdict: string,
    error?: string,
    trace?: GenerationStep,
  ): Promise<Extract<GenerationOutcome, { status: 'rejected' }>> {
    await this.step(
      {
        ...(trace ?? { step: 'gate', ...EMPTY, costUsd: 0, latencyMs: 0 }),
        status: 'rejected',
        verdict,
        ...(error && { error }),
      },
      { status: 'rejected', finishedAt: this.now() },
    );
    return { status: 'rejected', runId: this.id, verdict };
  }
}

/** Structured output is JSON text; a refusal or a cut-off reply may not be. */
function json(
  r: Extract<LlmResult, { ok: true }>,
): { ok: true; value: unknown } | { ok: false; error: string; value?: undefined } {
  if (r.stopReason === 'refusal') return { ok: false, error: 'refusal' };
  if (r.stopReason === 'max_tokens') return { ok: false, error: 'max_tokens' };
  try {
    return { ok: true, value: JSON.parse(r.text) };
  } catch {
    return { ok: false, error: 'unparsed' };
  }
}

/** Issue paths only (`chapters.0.title`): Zod messages can quote model text. */
const paths = (e: { issues: { path: PropertyKey[] }[] }) =>
  [...new Set(e.issues.map((i) => i.path.join('.')))].slice(0, 50);
