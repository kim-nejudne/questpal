// Guardrail layers 1–2 (spec §7.10): code checks, then the Haiku classifier, on free text only.
// A blocked text is flagged by verdict and stage; its words are never stored (§10.1).
import { Inject, Injectable } from '@nestjs/common';
import { ClassifierOutput, loadPrompt } from '@questpal/prompts';
import { MODELS } from '@questpal/shared';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { safetyFlags, type SpendCategory } from '../db/schema.js';
import { escapeTags } from '../dm/context.js';
import { LlmService } from '../llm/llm.service.js';
import type { CapName } from '../spend/spend.service.js';
import { codeCheck, type CodeRule, type Verdict } from './code-layer.js';

export type GuardResult =
  | { ok: true }
  | { ok: false; verdict: Exclude<Verdict, 'ok'>; stage: 'code'; rule: CodeRule }
  | { ok: false; verdict: Exclude<Verdict, 'ok'>; stage: 'classifier'; llmCallId: string }
  /** The classifier could not run or answer: the text is not let through (fail closed). */
  | { ok: false; verdict: null; reason: 'capped'; cap: CapName }
  | { ok: false; verdict: null; reason: 'paused' | 'error' };

export interface GuardScope {
  category: SpendCategory;
  /** The guest session: the per-session cap and its safety flags. */
  sessionId?: string;
  /** A family table's playthrough and the hero whose words these are: the parent's flag (F67). */
  playthroughId?: string;
  heroId?: string;
  kind: 'input' | 'name';
  /** Fake mode: the classifier's script (an eval scenario's, F41); defaults to `classifier`. */
  scenario?: string;
}

/** The verdict from the model's reply: bare JSON or JSON in a fence; anything else is null. */
export function parseVerdict(text: string): Verdict | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return null;
  try {
    const parsed = ClassifierOutput.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data.verdict : null;
  } catch {
    return null;
  }
}

@Injectable()
export class InputGuard {
  constructor(
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(DB) private readonly db: Db,
  ) {}

  async check(text: string, scope: GuardScope): Promise<GuardResult> {
    const hit = codeCheck(text);
    if (hit) {
      const verdict = hit.verdict as Exclude<Verdict, 'ok'>;
      await this.flag(scope, verdict, { stage: 'code', rule: hit.rule });
      return { ok: false, verdict, stage: 'code', rule: hit.rule };
    }
    const prompt = loadPrompt('classifier');
    const r = await this.llm.call({
      category: scope.category,
      purpose: 'classifier',
      model: MODELS.haiku,
      system: [{ text: prompt.text }],
      messages: [{ role: 'user', content: `<player_action>${escapeTags(text)}</player_action>` }],
      promptHash: prompt.hash,
      sessionId: scope.sessionId,
      scenario: scope.scenario,
    });
    if (!r.ok)
      return r.reason === 'capped'
        ? { ok: false, verdict: null, reason: 'capped', cap: r.cap }
        : { ok: false, verdict: null, reason: r.reason === 'not_configured' ? 'paused' : 'error' };
    const verdict = parseVerdict(r.text);
    await this.llm.annotate(r.id, {
      guardrailVerdicts: [{ stage: 'input', verdict: verdict ?? 'unparsed' }],
    });
    if (!verdict) return { ok: false, verdict: null, reason: 'error' };
    if (verdict === 'ok') return { ok: true };
    await this.flag(scope, verdict, { stage: 'classifier', llmCallId: r.id });
    return { ok: false, verdict, stage: 'classifier', llmCallId: r.id };
  }

  private async flag(
    scope: GuardScope,
    verdict: Verdict,
    details: { stage: 'code' | 'classifier'; rule?: string; llmCallId?: string },
  ): Promise<void> {
    await this.db.insert(safetyFlags).values({
      guestSessionId: scope.sessionId,
      playthroughId: scope.playthroughId,
      kind: scope.kind,
      verdict,
      details: { ...details, ...(scope.heroId && { heroId: scope.heroId }) },
    });
  }
}
