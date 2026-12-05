// Campaign generation, spec §7.7 L1–L8 (D22): input gate (Haiku), outline (Opus, structured),
// expansion (Opus, structured, cached prefix), then code validation, balance and repair (code fixes,
// auto-tune, ≤2 Opus JSON Patches), then the safety and quality review (Haiku, one Opus repair) and
// storage as a draft version. Every step is traced in `generation_runs.steps`. DECISIONS 68–70.
import { Inject, Injectable } from '@nestjs/common';
import {
  GenerationOutline,
  GenerationPatch,
  GenerationReview,
  loadPrompt,
} from '@questpal/prompts';
import { autoTune } from '@questpal/rules';
import {
  Campaign,
  estimateTokens,
  validateCampaign,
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
  PATCH_FORMAT,
  REVIEW_FORMAT,
  systemBlocks,
} from './request.js';
import {
  applyPatch,
  balanceProblem,
  codeFix,
  issueProblem,
  REPAIR_MAX_TOKENS,
  REPAIR_ROUNDS,
  repairMessage,
  schemaProblems,
  traceOf,
  traceOp,
  type Problem,
} from './repair.js';
import {
  readReview,
  REVIEW_MAX_TOKENS,
  reviewMessage,
  reviewSections,
  type ReviewResult,
} from './review.js';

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
  /** `reasons`: what was still wrong after the last repair (`<code> <path>`), when the check gave up. */
  | {
      status: 'failed';
      runId: string;
      step: GenerationStep['step'];
      error: string;
      reasons?: string[];
    }
  /**
   * Passed L4 (Zod and code checks), L5 (balance) and L7 (review), after any fixes and repairs, and
   * stored (L8) as version 1 of a new draft campaign, awaiting parent or admin approval.
   */
  | {
      status: 'stored';
      runId: string;
      campaignId: string;
      versionId: string;
      campaign: Campaign;
      scores: { themeFit: number; ageFit: number };
    };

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
    const parsed = Campaign.safeParse(draft);
    await run.step(
      { ...e.trace, status: 'ok', ...(!parsed.success && { issues: paths(parsed.error) }) },
      { draft, status: 'expanded' },
    );
    const valid = await this.checkAndRepair(run, draft, inputs, opts);
    if ('outcome' in valid) return valid.outcome;
    return this.reviewAndStore(run, valid.campaign, inputs, opts, hash);
  }

  /**
   * L7: Haiku reviews every section; failing ones get one Opus patch, which must pass L4–L5 again,
   * then a second review. L8: what passes is stored as a draft version with the finished trace.
   */
  private async reviewAndStore(
    run: Run,
    campaign: Campaign,
    inputs: GenerationInputs,
    opts: GenerationOptions,
    inputHash: string,
  ): Promise<GenerationOutcome> {
    let review = await this.review(run, campaign, inputs, opts, true);
    if ('outcome' in review) return review.outcome;
    if (review.problems.length > 0) {
      const r = await this.repair(
        run,
        campaign,
        inputs,
        opts,
        review.problems,
        'generation-review-repair',
      );
      if ('outcome' in r) return r.outcome;
      if ('failed' in r) {
        const reasons = review.problems.map(traceOf);
        const { error, ...step } = r.failed;
        return { ...(await run.fail(step, error!)), reasons };
      }
      // The rewrite must still be a valid, balanced campaign; only one repair is allowed here (§7.7).
      const checked = await this.check(run, r.draft);
      if (!('campaign' in checked)) {
        const left = checked.problems.map(traceOf);
        return {
          ...(await run.fail({ ...checked.trace, issues: left }, 'unrepaired', {
            draft: checked.draft,
          })),
          reasons: left,
        };
      }
      campaign = checked.campaign;
      review = await this.review(run, campaign, inputs, opts, false);
      if ('outcome' in review) return review.outcome;
    }
    return this.store(run, campaign, opts, inputHash, review.scores);
  }

  /**
   * One L7 review. A failing first review is recorded and returned for the repair; a failing second
   * one (`last`) ends the run with its reasons (`<category> <section>`).
   */
  private async review(
    run: Run,
    campaign: Campaign,
    inputs: GenerationInputs,
    opts: GenerationOptions,
    first: boolean,
  ): Promise<{ outcome: GenerationOutcome } | ReviewResult> {
    const prompt = loadPrompt('generation-review');
    const r = await this.call(run, 'review', opts, {
      purpose: 'review',
      model: MODELS.haiku,
      system: [{ text: prompt.text }],
      messages: [{ role: 'user', content: reviewMessage(inputs, campaign) }],
      format: REVIEW_FORMAT,
      maxTokens: REVIEW_MAX_TOKENS,
      promptHash: prompt.hash,
      scenario: 'generation-review',
    });
    if ('outcome' in r) return r;
    // Fail closed: a reply that doesn't parse or misses a section never passes a campaign.
    const reply = json(r.result);
    const parsed = GenerationReview.safeParse(reply.value);
    const result = parsed.success
      ? readReview(Object.keys(reviewSections(campaign)), parsed.data)
      : null;
    if (!result) {
      const error = !reply.ok ? reply.error : !parsed.success ? 'schema' : 'incomplete';
      return { outcome: await run.fail(r.trace, error, { draft: campaign }) };
    }
    const issues = result.problems.map(traceOf);
    const trace: GenerationStep = {
      ...r.trace,
      scores: result.scores,
      ...(issues.length > 0 && { status: 'failed', issues }),
    };
    if (issues.length > 0 && !first)
      return {
        outcome: {
          ...(await run.fail(trace, 'unsafe', { draft: campaign })),
          reasons: issues,
        },
      };
    await run.step(trace, { draft: campaign });
    return result;
  }

  /** L8: a new draft campaign with this version, and the run finished and pointing at it. */
  private async store(
    run: Run,
    campaign: Campaign,
    opts: GenerationOptions,
    inputHash: string,
    scores: { themeFit: number; ageFit: number },
  ): Promise<GenerationOutcome> {
    const started = performance.now();
    const ids = await this.db
      .transaction(async (tx) => {
        const [c] = await tx
          .insert(campaigns)
          .values({
            familyId: opts.familyId ?? null,
            title: campaign.meta.title,
            themeId: campaign.meta.themeId,
          })
          .returning({ id: campaigns.id });
        const [v] = await tx
          .insert(campaignVersions)
          .values({
            campaignId: c!.id,
            version: campaign.meta.version,
            json: campaign,
            tokenCount: estimateTokens(campaign),
            inputHash,
          })
          .returning({ id: campaignVersions.id });
        await tx
          .update(generationRuns)
          .set({
            status: 'stored',
            campaignVersionId: v!.id,
            draft: campaign,
            finishedAt: this.now(),
          })
          .where(eq(generationRuns.id, run.id));
        return { campaignId: c!.id, versionId: v!.id };
      })
      .catch(() => null);
    // A failed write must still end the run (its spend is already recorded), not leave it running.
    if (!ids) {
      const latencyMs = Math.round(performance.now() - started);
      return run.fail(
        { step: 'store', status: 'failed', ...EMPTY, costUsd: 0, latencyMs },
        'store',
        {
          draft: campaign,
        },
      );
    }
    return { status: 'stored', runId: run.id, ...ids, campaign, scores };
  }

  /**
   * L4 (Zod, then code fixes, then the code checks) and L5 (balance auto-tune) on the draft; what is
   * left goes to an L6 Opus JSON Patch, at most REPAIR_ROUNDS times. The check after the last repair
   * is the third failure and ends the run with its reasons.
   */
  private async checkAndRepair(
    run: Run,
    draft: unknown,
    inputs: GenerationInputs,
    opts: GenerationOptions,
  ): Promise<{ campaign: Campaign } | { outcome: GenerationOutcome }> {
    for (let round = 0; ; round++) {
      const checked = await this.check(run, draft);
      if ('campaign' in checked) return checked;
      const { problems, trace } = checked;
      draft = checked.draft; // with its code fixes and tuned numbers, which the repair builds on
      const reasons = problems.map(traceOf);
      if (round === REPAIR_ROUNDS)
        return {
          outcome: {
            ...(await run.fail({ ...trace, issues: reasons }, 'unrepaired', { draft })),
            reasons,
          },
        };
      await run.step({ ...trace, status: 'failed', issues: reasons }, { draft });

      const r = await this.repair(run, draft, inputs, opts, problems, 'generation-repair');
      if ('outcome' in r) return r;
      // A patch that doesn't parse or apply leaves the draft as it was: the round is spent.
      if ('failed' in r) await run.step(r.failed);
      else draft = r.draft;
    }
  }

  /**
   * One Opus JSON Patch on the draft (L6, and L7's one repair). A patch that applies is recorded and
   * returns the new draft; one that doesn't parse or apply returns its failed step for the caller.
   */
  private async repair(
    run: Run,
    draft: unknown,
    inputs: GenerationInputs,
    opts: GenerationOptions,
    problems: Problem[],
    scenario: string,
  ): Promise<{ outcome: GenerationOutcome } | { draft: unknown } | { failed: GenerationStep }> {
    const r = await this.call(run, 'repair', opts, {
      purpose: 'repair',
      model: MODELS.opus,
      system: systemBlocks(inputs, 'expansion'),
      messages: [{ role: 'user', content: repairMessage(inputs, draft, problems) }],
      format: PATCH_FORMAT,
      maxTokens: REPAIR_MAX_TOKENS,
      promptHash: loadPrompt('generation-repair').hash,
      scenario,
    });
    if ('outcome' in r) return r;
    const reply = json(r.result);
    const patch = GenerationPatch.safeParse(reply.value);
    const applied = patch.success ? applyPatch(draft, patch.data.ops) : null;
    const fixes = patch.success ? patch.data.ops.map(traceOp) : undefined;
    if (!applied?.ok) {
      const error = !reply.ok ? reply.error : !applied ? 'schema' : applied.error;
      return { failed: { ...r.trace, status: 'failed', error, ...(fixes && { fixes }) } };
    }
    // The patch can't set what code owns (§5.2): meta is filled in again.
    const next = fixMeta(applied.doc, inputs, run.id);
    await run.step({ ...r.trace, status: 'ok', fixes }, { draft: next });
    return { draft: next };
  }

  /**
   * One L4 + L5 pass ($0): the campaign when nothing is left to fix; otherwise the problems, the
   * draft with whatever code could fix, and the failing step's trace for the caller to record.
   */
  private async check(
    run: Run,
    draft: unknown,
  ): Promise<
    { campaign: Campaign } | { problems: Problem[]; draft: unknown; trace: GenerationStep }
  > {
    const started = performance.now();
    const validated = (fixes: string[] = []): GenerationStep => ({
      step: 'validate',
      status: 'ok',
      ...EMPTY,
      costUsd: 0,
      latencyMs: Math.round(performance.now() - started),
      ...(fixes.length > 0 && { fixes }),
    });
    const parsed = Campaign.safeParse(draft);
    if (!parsed.success)
      return { problems: schemaProblems(parsed.error), draft, trace: validated() };
    const { campaign, fixes } = codeFix(parsed.data);
    const issues = validateCampaign(campaign);
    if (issues.length > 0)
      return { problems: issues.map(issueProblem), draft: campaign, trace: validated(fixes) };
    await run.step(validated(fixes));

    // shortcut: 1,000 fights per encounter run on the event loop (~0.15 s each, up to a few seconds
    // with tuning); move L5 to a worker thread before a route lets families start runs (Backlog).
    const balanceStart = performance.now();
    const tuned = autoTune(campaign);
    const trace: GenerationStep = {
      step: 'balance',
      status: 'ok',
      ...EMPTY,
      costUsd: 0,
      latencyMs: Math.round(performance.now() - balanceStart),
      ...(tuned.changes.length > 0 && {
        fixes: tuned.changes.map((c) => {
          const i = tuned.campaign.monsters.findIndex((m) => m.id === c.monsterId);
          return `monsters.${i}.${c.field} ${c.from}→${c.to}`;
        }),
      }),
    };
    if (tuned.ok) {
      await run.step(trace);
      return { campaign: tuned.campaign };
    }
    const problems = tuned.report.flatMap((b, i) => (b.ok ? [] : [balanceProblem(b, i)]));
    return { problems, draft: tuned.campaign, trace };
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
    set: Partial<typeof generationRuns.$inferInsert> = {},
  ): Promise<Extract<GenerationOutcome, { status: 'failed' }>> {
    await this.step(
      { ...s, status: 'failed', error },
      { ...set, status: 'failed', finishedAt: this.now() },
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
