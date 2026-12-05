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
  /** L5: encounters inside their win-rate targets before and after the auto-tune, of how many (§8). */
  inTarget?: { before: number; after: number; of: number };
  /** L7: theme and age fit (1–5), averaged over the campaign's sections. */
  scores?: { themeFit: number; ageFit: number };
};

/** What a run ends with (`GenerationService.run`, apps/api). */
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

/**
 * `POST /api/admin/generate`'s stream (F49): the run's id once its row exists, each step as it
 * finishes, then the outcome (a `stored` one without its campaign: the page loads it, as it does a
 * duplicate). A stream cut short leaves the run going; `GET /api/admin/generation-runs/:id` follows it.
 */
export type GenerationEvent =
  | { type: 'run'; runId: string }
  | { type: 'step'; step: GenerationStep }
  | { type: 'done'; outcome: DistributiveOmit<GenerationOutcome, 'campaign'> }
  | { type: 'error'; error: 'server' };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** `GET /api/admin/generation-runs/:id`: a run's progress, for a page whose stream was cut. */
export type AdminGenerationRun = {
  status: 'running' | 'rejected' | 'paused' | 'failed' | 'expanded' | 'stored';
  steps: GenerationStep[];
  costUsd: number;
  /** Set once stored. */
  campaignId: string | null;
};

/** `GET /api/admin/campaigns/:id`: a library campaign's newest version, with every spoiler. */
export type AdminCampaignView = {
  campaignId: string;
  versionId: string;
  status: 'draft' | 'approved' | 'archived';
  /** The demo slug once approved as a demo one-shot. */
  slug: string | null;
  campaign: Campaign;
  /** The last L7 review's fit scores, when the pipeline made it. */
  scores: { themeFit: number; ageFit: number } | null;
  /** The whole run's spend, when the pipeline made it. */
  costUsd: number | null;
};

/** `POST /api/admin/campaigns/:id/approve`. */
export type AdminApproval = { status: 'approved'; slug: string | null };

/**
 * `GET /api/workshop` (F50, public): how each approved library one-shot was generated. A whitelist:
 * the public summary and the step trace (numbers and codes), never `dmOnly` text, the admin's idea,
 * an LLM call id or a monster's numbers (DECISIONS 72).
 */
export type WorkshopStep = Omit<GenerationStep, 'llmCallId'>; // built field by field (publicStep)
export type WorkshopCampaign = {
  title: string;
  themeId: string;
  ageRange: { min: number; max: number };
  length: Campaign['meta']['length'];
  tone: Campaign['meta']['tone'];
  /** `meta.summary.public`. */
  summary: string;
  approvedAt: string;
  costUsd: number;
  steps: WorkshopStep[];
};
export type WorkshopData = { campaigns: WorkshopCampaign[] };

/** The progress a family sees (§4.4): the trace's steps grouped into five phases. */
export const GENERATION_PHASES = ['outline', 'world', 'chapters', 'rules', 'safety'] as const;
export type GenerationPhase = (typeof GENERATION_PHASES)[number];
export type PhaseState = 'done' | 'active' | 'waiting' | 'stopped';
export type RunStatus = AdminGenerationRun['status'];

/**
 * Outline is L2; World and Chapters are both the one L3 expansion call, so they run and finish
 * together; Rules check is L4–L6 until the first review; Safety review is L7 (with its repair) and L8.
 * SPEC-QUESTION: §4.4 lists World and Chapters as two steps of one model call (DECISIONS 92).
 */
export function generationPhases(
  steps: GenerationStep[],
  status: RunStatus,
): { phase: GenerationPhase; state: PhaseState }[] {
  const ok = (name: GenerationStep['step']) => steps.some((s) => s.step === name && s.status === 'ok'); // prettier-ignore
  const done =
    status === 'stored'
      ? 5
      : steps.some((s) => s.step === 'review')
        ? 4
        : ok('expansion')
          ? 3
          : ok('outline')
            ? 1
            : 0;
  const now: PhaseState = status === 'running' || status === 'expanded' ? 'active' : 'stopped';
  return GENERATION_PHASES.map((phase, i) => ({
    phase,
    state: i < done ? 'done' : i === done || (done === 1 && i === 2) ? now : 'waiting',
  }));
}

/** `POST /api/family/generate` (F72): past the input gate the run goes on in the background. */
export type FamilyGenerationStart =
  | { status: 'running'; runId: string }
  /** The family already has a campaign from these inputs (§4.4, H8). */
  | { status: 'duplicate'; campaignId: string; title: string }
  | { status: 'rejected' }
  | { status: 'paused' }
  /** `budget`: the family's monthly spend cap stopped it. */
  | { status: 'failed'; budget: boolean };

/** `GET /api/family/generation-runs/:id`: a family's own run, as phases (no codes or numbers). */
export type FamilyGenerationRun = {
  status: 'running' | 'stored' | 'failed' | 'paused' | 'rejected';
  phases: { phase: GenerationPhase; state: PhaseState }[];
  budget: boolean;
  /** Set once stored. */
  campaignId: string | null;
  scores: { themeFit: number; ageFit: number } | null;
};

// The approval screen (spec §4.4, F73, DECISIONS 93): a family's own campaign, its spoilers behind
// the parent PIN, part regeneration (H6) and Approve.

/** `GET /api/family/campaigns/:id`: the newest version, player-safe fields only. */
export type FamilyCampaignView = {
  id: string;
  status: 'draft' | 'approved';
  version: number;
  title: string;
  themeId: string;
  length: Campaign['meta']['length'];
  ageRange: { min: number; max: number };
  tone: string;
  /** `meta.summary.public`. */
  hook: string;
  chapters: number;
  /** The review's theme and age fit (1–5) for this version; null when it has none. */
  scores: { themeFit: number; ageFit: number } | null;
};

/** `POST /api/family/campaigns/:id/spoilers` (needs the PIN): every section with its text. */
export type CampaignSpoilers = {
  version: number;
  /** The review's sections (`world`, `chapters.0`, `npcs.2`…), in reading order. */
  sections: { key: string; value: unknown }[];
};

/** A section a parent may have rewritten: every reviewed one but the heroes, whose stats are fixed. */
export const isCampaignPart = (key: string): boolean => key !== 'archetypes';

/** `POST /api/family/campaigns/:id/parts`: rewrite one part of the version the parent saw. */
export const RegeneratePart = z.strictObject({
  part: z.string().regex(/^[a-z]+(\.\d{1,3})?$/),
  version: z.int().min(1),
});
export type RegeneratePart = z.infer<typeof RegeneratePart>;

/** `POST /api/family/campaigns/:id/approve`: approves the version the parent saw. */
export const ApproveCampaign = z.strictObject({ version: z.int().min(1) });
export type ApproveCampaign = z.infer<typeof ApproveCampaign>;
