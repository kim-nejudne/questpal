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
import { tuneSteps } from '@questpal/rules';
import { setImmediate as nextTick } from 'node:timers/promises';
import {
  Campaign,
  estimateTokens,
  validateCampaign,
  GenerationInputs,
  MODELS,
  type GenerationOutcome,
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
  EXPANSION_MAX_TOKENS,
  expansionMessage,
  fixMeta,
  gateText,
  inputHash,
  keepMeta,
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
  inPart,
  issueProblem,
  partMessage,
  REPAIR_MAX_TOKENS,
  REPAIR_ROUNDS,
  repairMessage,
  schemaProblems,
  traceOf,
  traceOp,
  type Problem,
} from './repair.js';
import {
  blendScores,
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
  /** Called once the run's row exists (not for a paused or duplicate request). */
  onRun?: (runId: string) => void;
  /** Called with each step as it is recorded. */
  onStep?: (step: GenerationStep) => void;
}

export type { GenerationOutcome };

type Scores = { themeFit: number; ageFit: number };

/** A part regeneration's starting point (H6): the version the parent saw and the run's inputs. */
export interface PartBase {
  campaignId: string;
  version: number;
  campaign: Campaign;
  /** The inputs of the run that made it, its free text already past the gate. */
  inputs: GenerationInputs;
  inputHash: string | null;
  /** A review section's key (`npcs.0`). */
  part: string;
  scores: Scores | null;
}

/** What differs between a full run and a part regeneration in L4–L8. */
interface Pass {
  /** The fields code owns, filled in again after every model patch (§5.2). */
  fix: (doc: unknown) => unknown;
  /** A part regeneration's part: the only section a patch may touch and the review reads. */
  part?: string;
  /** This version's scores from its review's. */
  scores: (s: Scores) => Scores;
  /** L8. */
  store: (campaign: Campaign, scores: Scores) => Promise<GenerationOutcome>;
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Written = { campaignId: string; versionId: string } | 'changed';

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
    const run = new Run(row!.id, this.db, this.now, opts.onStep);
    opts.onRun?.(run.id);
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
      // SPEC-QUESTION: §7.7 says structured output or forced tool; Opus 5.5 refuses a forced tool and
      // the Campaign schema's grammar is over the API's size limit (B19), so it is JSON text L4 checks.
      maxTokens: EXPANSION_MAX_TOKENS,
      promptHash: generation.hash,
      scenario: 'generation-expand',
    });
    if ('outcome' in e) return e.outcome;
    const draftJson = json(e.result);
    if (!draftJson.ok) return run.fail(e.trace, draftJson.error);
    const pass: Pass = {
      fix: (d) => fixMeta(d, inputs, run.id),
      scores: (s) => s,
      store: (c, scores) => this.store(run, c, scores, (tx) => this.newCampaign(tx, c, opts, hash)), // prettier-ignore
    };
    const draft = pass.fix(draftJson.value);
    const parsed = Campaign.safeParse(draft);
    await run.step(
      { ...e.trace, status: 'ok', ...(!parsed.success && { issues: paths(parsed.error) }) },
      { draft, status: 'expanded' },
    );
    const valid = await this.checkAndRepair(run, draft, inputs, opts, pass);
    if ('outcome' in valid) return valid.outcome;
    return this.reviewAndStore(run, valid.campaign, inputs, opts, pass);
  }

  /**
   * Part regeneration (H6, §7.7): L3–L7 scoped to one part of a family's draft. L3 is one Opus JSON
   * Patch inside the part (after the expansion's cached prefix); L4–L6 check the whole campaign and
   * any repair stays inside the part; L7 reviews the part only. L8 stores the next version of the
   * same campaign, everything outside the part as it was. No gate: the inputs already passed it.
   */
  async regenerate(base: PartBase, opts: GenerationOptions): Promise<GenerationOutcome> {
    const inputs = GenerationInputs.parse(base.inputs);
    if (opts.category !== 'family' || !opts.familyId)
      throw new Error('part regeneration is a family’s, on its own budget');
    if (!(await this.enabled(opts))) return { status: 'paused' };
    const [row] = await this.db
      .insert(generationRuns)
      .values({
        familyId: opts.familyId,
        category: opts.category,
        inputs,
        inputHash: base.inputHash,
      }) // prettier-ignore
      .returning({ id: generationRuns.id });
    const run = new Run(row!.id, this.db, this.now, opts.onStep);
    opts.onRun?.(run.id);
    const sections = Object.keys(reviewSections(base.campaign)).length;
    const pass: Pass = {
      part: base.part,
      fix: (d) => keepMeta(d, base.campaign.meta, base.version + 1),
      scores: (s) => (base.scores ? blendScores(base.scores, s, sections) : s),
      store: (c, scores) =>
        this.store(run, c, scores, (tx) => this.nextVersion(tx, c, base, opts.familyId!)),
    };

    const prompt = loadPrompt('generation-part');
    const e = await this.call(run, 'expansion', opts, {
      purpose: 'generation',
      model: MODELS.opus,
      system: systemBlocks(inputs, 'expansion'),
      messages: [{ role: 'user', content: partMessage(inputs, base.campaign, base.part) }],
      format: PATCH_FORMAT,
      maxTokens: REPAIR_MAX_TOKENS,
      promptHash: prompt.hash,
      scenario: 'generation-part',
    });
    if ('outcome' in e) return e.outcome;
    const patched = this.patched(e.result, base.campaign, pass);
    if ('error' in patched) {
      const { error, fixes } = patched;
      return run.fail({ ...e.trace, ...(fixes && { fixes }) }, error);
    }
    await run.step(
      { ...e.trace, status: 'ok', fixes: patched.fixes },
      { draft: patched.doc, status: 'expanded' },
    );
    const valid = await this.checkAndRepair(run, patched.doc, inputs, opts, pass);
    if ('outcome' in valid) return valid.outcome;
    return this.reviewAndStore(run, valid.campaign, inputs, opts, pass);
  }

  /**
   * A model's JSON Patch applied to `draft`, all or nothing, with code's fields filled in again. A
   * part regeneration's patch must stay inside its part (`scope`).
   */
  private patched(
    result: Extract<LlmResult, { ok: true }>,
    draft: unknown,
    pass: Pass,
  ): { doc: unknown; fixes: string[] } | { error: string; fixes?: string[]; detail?: string } {
    const reply = json(result);
    const patch = GenerationPatch.safeParse(reply.value);
    if (!patch.success) return { error: reply.ok ? 'schema' : reply.error };
    const fixes = patch.data.ops.map(traceOp);
    const { part } = pass;
    if (part && !patch.data.ops.every((o) => inPart(o, part))) return { error: 'scope', fixes };
    const applied = applyPatch(draft, patch.data.ops);
    if (!applied.ok) return { error: applied.error, fixes, detail: applied.detail };
    return { doc: pass.fix(applied.doc), fixes };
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
    pass: Pass,
  ): Promise<GenerationOutcome> {
    let review = await this.review(run, campaign, inputs, opts, true, pass);
    if ('outcome' in review) return review.outcome;
    if (review.problems.length > 0) {
      const r = await this.repair(
        run,
        campaign,
        inputs,
        opts,
        review.problems,
        'generation-review-repair',
        pass,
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
      review = await this.review(run, campaign, inputs, opts, false, pass);
      if ('outcome' in review) return review.outcome;
    }
    return pass.store(campaign, review.scores);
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
    pass: Pass,
  ): Promise<{ outcome: GenerationOutcome } | ReviewResult> {
    const sections = pass.part ? [pass.part] : Object.keys(reviewSections(campaign));
    const ask = async (only?: string[]) => {
      const prompt = loadPrompt('generation-review');
      const r = await this.call(run, 'review', opts, {
        purpose: 'review',
        model: MODELS.haiku,
        system: [{ text: prompt.text }],
        messages: [{ role: 'user', content: reviewMessage(inputs, campaign, only) }],
        format: REVIEW_FORMAT,
        maxTokens: REVIEW_MAX_TOKENS,
        promptHash: prompt.hash,
        scenario: pass.part ? 'generation-review-part' : 'generation-review',
      });
      if ('outcome' in r) return r;
      // Fail closed: a reply that doesn't parse never passes a campaign.
      const reply = json(r.result);
      const parsed = GenerationReview.safeParse(reply.value);
      if (parsed.success) return { rows: parsed.data.sections, trace: r.trace };
      const error = !reply.ok ? reply.error : 'schema';
      return { outcome: await run.fail(r.trace, error, { draft: campaign }) };
    };
    let r = await ask(pass.part ? sections : undefined);
    if ('outcome' in r) return r;
    let rows = r.rows;
    let read = readReview(sections, { sections: rows });
    // B22: a reply that skips, misnames or repeats sections gets one second look at the ones it
    // missed; a section still unreviewed after that never passes (DECISIONS 70, 120).
    if (read.missing.length > 0) {
      await run.step({
        ...r.trace,
        status: 'failed',
        issues: read.missing.map((k) => `missing ${k}`),
      });
      r = await ask(read.missing);
      if ('outcome' in r) return r;
      rows = [...rows, ...r.rows];
      read = readReview(sections, { sections: rows });
      if (read.missing.length > 0) {
        const issues = read.missing.map((k) => `missing ${k}`);
        return {
          outcome: await run.fail({ ...r.trace, issues }, 'incomplete', { draft: campaign }),
        };
      }
    }
    const result = { problems: read.problems, scores: pass.scores(read.scores) };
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

  /**
   * L8: `write` saves the version in one transaction with the run finished and pointing at it. A
   * failed or refused write still ends the run (its spend is already recorded), never left running.
   */
  private async store(
    run: Run,
    campaign: Campaign,
    scores: Scores,
    write: (tx: Tx) => Promise<Written>,
  ): Promise<GenerationOutcome> {
    const started = performance.now();
    const ids = await this.db
      .transaction(async (tx): Promise<Written> => {
        const w = await write(tx);
        if (w === 'changed') return w;
        await tx
          .update(generationRuns)
          .set({
            status: 'stored',
            campaignVersionId: w.versionId,
            draft: campaign,
            finishedAt: this.now(),
          }) // prettier-ignore
          .where(eq(generationRuns.id, run.id));
        return w;
      })
      .catch(() => null);
    if (!ids || ids === 'changed') {
      const latencyMs = Math.round(performance.now() - started);
      return run.fail(
        { step: 'store', status: 'failed', ...EMPTY, costUsd: 0, latencyMs },
        ids ?? 'store',
        { draft: campaign },
      );
    }
    return { status: 'stored', runId: run.id, ...ids, campaign, scores };
  }

  /** A full run's L8: a new draft campaign holding version 1. */
  private async newCampaign(
    tx: Tx,
    campaign: Campaign,
    opts: GenerationOptions,
    inputHash: string,
  ): Promise<Written> {
    const [c] = await tx
      .insert(campaigns)
      .values({
        familyId: opts.familyId ?? null,
        title: campaign.meta.title,
        themeId: campaign.meta.themeId,
      }) // prettier-ignore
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
    return { campaignId: c!.id, versionId: v!.id };
  }

  /**
   * A part regeneration's L8: the campaign's next version. `changed` (nothing written) when the
   * campaign was approved, archived or given another version since the parent asked.
   */
  private async nextVersion(
    tx: Tx,
    campaign: Campaign,
    base: PartBase,
    familyId: string,
  ): Promise<Written> {
    const [c] = await tx
      .select({ status: campaigns.status })
      .from(campaigns)
      .where(and(eq(campaigns.id, base.campaignId), eq(campaigns.familyId, familyId)))
      .for('update');
    const [newest] = await tx
      .select({ version: campaignVersions.version })
      .from(campaignVersions)
      .where(eq(campaignVersions.campaignId, base.campaignId))
      .orderBy(desc(campaignVersions.version))
      .limit(1);
    if (c?.status !== 'draft' || newest?.version !== base.version) return 'changed';
    const [v] = await tx
      .insert(campaignVersions)
      .values({
        campaignId: base.campaignId,
        version: base.version + 1,
        json: campaign,
        tokenCount: estimateTokens(campaign),
        inputHash: base.inputHash,
      })
      .returning({ id: campaignVersions.id });
    await tx.update(campaigns).set({ title: campaign.meta.title }).where(eq(campaigns.id, base.campaignId)); // prettier-ignore
    return { campaignId: base.campaignId, versionId: v!.id };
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
    pass: Pass,
  ): Promise<{ campaign: Campaign } | { outcome: GenerationOutcome }> {
    let failedPatch: Problem | undefined; // why the last round's patch didn't apply (B25)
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

      const asked = failedPatch ? [...problems, failedPatch] : problems;
      const r = await this.repair(run, draft, inputs, opts, asked, 'generation-repair', pass);
      if ('outcome' in r) return r;
      // A patch that doesn't parse or apply leaves the draft as it was: the round is spent, and the
      // next round is told why, so it doesn't send the same patch again.
      failedPatch = 'failed' in r ? r.why : undefined;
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
    pass: Pass,
  ): Promise<
    { outcome: GenerationOutcome } | { draft: unknown } | { failed: GenerationStep; why?: Problem }
  > {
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
    // The patch can't set what code owns (§5.2): meta is filled in again.
    const p = this.patched(r.result, draft, pass);
    if ('error' in p) {
      const { error, fixes, detail } = p;
      const why = detail && {
        code: 'patch',
        path: '',
        detail: `your last JSON Patch was not applied, so the draft above is unchanged: ${detail}`,
      };
      return {
        failed: { ...r.trace, status: 'failed', error, ...(fixes && { fixes }) },
        ...(why && { why }),
      };
    }
    await run.step({ ...r.trace, status: 'ok', fixes: p.fixes }, { draft: p.doc });
    return { draft: p.doc };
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
      return {
        problems: issues.map((i) => issueProblem(i, campaign)),
        draft: campaign,
        trace: validated(fixes),
      };
    await run.step(validated(fixes));

    // 1,000 fights per encounter (~0.15 s each, seconds with tuning): yield to the event loop after
    // each simulation, so live turns and other requests wait at most one encounter (DECISIONS 92).
    const balanceStart = performance.now();
    const steps = tuneSteps(campaign);
    let next = steps.next();
    while (!next.done) {
      await nextTick();
      next = steps.next();
    }
    const tuned = next.value;
    const trace: GenerationStep = {
      step: 'balance',
      status: 'ok',
      ...EMPTY,
      costUsd: 0,
      latencyMs: Math.round(performance.now() - balanceStart),
      inTarget: { before: tuned.inTargetBefore, after: tuned.report.filter((r) => r.ok).length, of: tuned.report.length }, // prettier-ignore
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
    private readonly onStep?: (step: GenerationStep) => void,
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
    this.onStep?.(s);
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
export function json(
  r: Pick<Extract<LlmResult, { ok: true }>, 'text' | 'stopReason'>,
): { ok: true; value: unknown } | { ok: false; error: string; value?: undefined } {
  if (r.stopReason === 'refusal') return { ok: false, error: 'refusal' };
  if (r.stopReason === 'max_tokens') return { ok: false, error: 'max_tokens' };
  try {
    // The expansion's reply is text, not structured output (B19): skip a code fence or a line around it.
    return { ok: true, value: JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) }; // prettier-ignore
  } catch {
    return { ok: false, error: 'unparsed' };
  }
}

/** Issue paths only (`chapters.0.title`): Zod messages can quote model text. */
const paths = (e: { issues: { path: PropertyKey[] }[] }) =>
  [...new Set(e.issues.map((i) => i.path.join('.')))].slice(0, 50);
