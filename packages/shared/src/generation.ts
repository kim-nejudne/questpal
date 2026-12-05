// Campaign generation inputs (spec §4.4, §6 limits, §7.7). The API body for /admin/generate (F49) and
// /family/generate (F60s); the pipeline itself is apps/api/src/generation.
import { z } from 'zod';
import { Campaign } from './campaign.js';
import { ThemeId } from './themes.js';

export const GENERATION_IDEA_MAX = 200;
// SPEC-QUESTION: §6 sets no limit for the "Other…" theme text (DECISIONS 68).
export const CUSTOM_THEME_MAX = 60;

const Meta = Campaign.shape.meta.shape;

export const GenerationInputs = z
  .strictObject({
    themeId: ThemeId,
    /** Only with `themeId: 'other'`. */
    customTheme: z.string().trim().min(1).max(CUSTOM_THEME_MAX).optional(),
    length: Meta.length,
    ageGroup: z.enum(['6-8', '9-10', '11-12']),
    tone: Meta.tone,
    partySize: z.int().min(1).max(4),
    idea: z.string().trim().min(1).max(GENERATION_IDEA_MAX).optional(),
  })
  .refine((i) => (i.themeId === 'other') === (i.customTheme !== undefined), {
    message: 'customTheme is required with the "other" theme, and only with it',
    path: ['customTheme'],
  });
export type GenerationInputs = z.infer<typeof GenerationInputs>;

/** One pipeline step's trace in `generation_runs.steps` (§6, §7.11): numbers and codes, no model text. */
export type GenerationStep = {
  /**
   * `validate` (L4) and `balance` (L5) are code, $0; `repair` (L6, and L7's one repair) is an Opus
   * JSON Patch; `review` (L7) is Haiku's per-section safety and fit review; `store` (L8) appears
   * only when saving the version failed.
   */
  step: 'gate' | 'outline' | 'expansion' | 'validate' | 'balance' | 'repair' | 'review' | 'store';
  status: 'ok' | 'skipped' | 'rejected' | 'failed';
  llmCallId?: string;
  model?: string;
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  /** A code: `capped:<cap>`, `not_configured`, `api_529`, `unparsed`, `max_tokens`, `refusal`, `schema`… */
  error?: string;
  /** The gate's verdict. */
  verdict?: string;
  /**
   * Problems found: Zod issue paths after L3, `<code> <path>` after L4–L5 and L7 (`dangling-id
   * encounters.0.monsters.0.monsterId`, `balance encounters.2`, `hard-rule npcs.0`). No ids, values or model text.
   */
  issues?: string[];
  /** What a step changed: code fixes (`monsters.0.hp 12→8`) and patch operations (`replace /x/0`). */
  fixes?: string[];
  /** L7: theme and age fit (1–5), averaged over the campaign's sections. */
  scores?: { themeFit: number; ageFit: number };
};
