// Guardrail layer 5 (spec §7.10, C6): Haiku checks each finished demo reply before it is stored,
// spoken or kept on screen. Anything but a parsed pass (a fail, a capped, failed or unparseable
// check) is not let through: the reply is retracted (DECISIONS 56).
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { GameState } from '@questpal/rules';
import { loadPrompt, OutputCheckOutput } from '@questpal/prompts';
import { AGE_GROUPS, MODELS, THEMES, type ThemeId, type TurnChoice } from '@questpal/shared';
import type { z } from 'zod';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { safetyFlags, type SpendCategory } from '../db/schema.js';
import { escapeTags } from '../dm/context.js';
import { LlmService } from '../llm/llm.service.js';

export type OutputVerdict = z.infer<typeof OutputCheckOutput>;
export type OutputResult =
  | { pass: true }
  /** `category` is null when the check could not run or answer (fail closed). */
  | { pass: false; category: Exclude<OutputVerdict['category'], null> | null };

/** The verdict from the model's reply: bare JSON or JSON in a fence; anything else is null. */
export function parseOutputVerdict(text: string): OutputVerdict | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return null;
  try {
    const parsed = OutputCheckOutput.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The check's user message: the age group's scariness, the theme's safety rules, and the reply with
 * its choices (both are model text a kid reads) inside `<dm_reply>`, escaped so it can't close it.
 */
export function outputCheckRequest(state: GameState, narration: string, choices: TurnChoice[]) {
  const theme = THEMES[state.campaign.meta.themeId as ThemeId] ?? THEMES.other;
  const reply = [narration, ...(choices.length ? ['', 'Choices:', ...choices.map((c) => `- ${c.text}`)] : [])].join('\n'); // prettier-ignore
  return [
    `Age group: ${state.ageGroup}. Scariness: ${AGE_GROUPS[state.ageGroup].scariness.text}.`,
    `Theme: ${theme.name}. Safety rules:`,
    ...theme.safetyRules.map((r) => `- ${r}`),
    '',
    `<dm_reply>${escapeTags(reply)}</dm_reply>`,
  ].join('\n');
}

export interface OutputScope {
  category: SpendCategory;
  /** The guest session: the per-session cap and its safety flags. */
  sessionId?: string;
  /** None for a session recap (F69), which has no turn. */
  turnId?: string;
  /** A family's flag goes with its playthrough (F67). */
  playthroughId?: string;
  /** Fake mode: the check's script (an eval's, F79b); defaults to `output-check`. */
  scenario?: string;
}

@Injectable()
export class OutputGuard {
  private readonly logger = new Logger(OutputGuard.name);

  constructor(
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(DB) private readonly db: Db,
  ) {}

  async check(
    state: GameState,
    narration: string,
    choices: TurnChoice[],
    scope: OutputScope,
  ): Promise<OutputResult> {
    const prompt = loadPrompt('output-check');
    const r = await this.llm.call({
      category: scope.category,
      purpose: 'output-check',
      model: MODELS.haiku,
      system: [{ text: prompt.text }],
      messages: [{ role: 'user', content: outputCheckRequest(state, narration, choices) }],
      promptHash: prompt.hash,
      sessionId: scope.sessionId,
      turnId: scope.turnId,
      scenario: scope.scenario,
    });
    const v = r.ok ? parseOutputVerdict(r.text) : null;
    if (r.ok)
      await this.llm.annotate(r.id, {
        guardrailVerdicts: [
          { stage: 'output', verdict: v?.verdict ?? 'unparsed', category: v?.category ?? null },
        ],
      });
    if (v?.verdict === 'pass') return { pass: true };
    // Codes only: the failed reply's words are never kept (§7.11). A failed write still retracts.
    await this.db
      .insert(safetyFlags)
      .values({
        guestSessionId: scope.sessionId,
        playthroughId: scope.playthroughId,
        turnId: scope.turnId,
        kind: 'output',
        verdict: v?.category ?? (r.ok ? 'unparsed' : r.reason),
        details: { stage: 'output', ...('id' in r && { llmCallId: r.id }) },
      })
      .catch((e: unknown) => this.logger.warn(`Output flag for turn ${scope.turnId ?? '(recap)'} failed: ${(e as Error).name}`)); // prettier-ignore
    return { pass: false, category: v?.category ?? null };
  }
}
