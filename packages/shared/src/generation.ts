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
  step: 'gate' | 'outline' | 'expansion';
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
  /** Zod issue paths of a draft that parsed as JSON but not as a Campaign (L4 repairs them, F47). */
  issues?: string[];
};
