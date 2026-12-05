// The public demo's session API (spec §4.2, §9.1): the start body, the one-shots visitors may play,
// the AI companion's archetype, and what restoring a session returns.
import { z } from 'zod';
import type { AgeGroupId } from './age-groups.js';
import { ArchetypeId } from './campaign.js';
import type { PlayerGame } from './projection.js';

/**
 * Campaign slugs a visitor may start, chosen by explicit slug (DECISIONS 41). `test-oneshot` is
 * seeded only into PGlite (dev, tests, Playwright), so production never finds it. F31/F52 add theirs.
 */
export const DEMO_ONE_SHOT_IDS = ['test-oneshot'] as const;

/** The companion covers the chosen hero's weakest stat (DECISIONS 45). */
export const COMPANION_FOR: Record<ArchetypeId, ArchetypeId> = {
  protector: 'brain',
  sharpshooter: 'protector',
  trickster: 'protector',
  brain: 'protector',
};

export const HERO_NAME_MAX = 20;

export const StartDemoSession = z.strictObject({
  oneShotId: z.string().min(1).max(64),
  archetype: ArchetypeId,
  // Letters, marks, spaces, apostrophes and hyphens only: no digits, links or tags in a name.
  name: z
    .string()
    .trim()
    .min(1)
    .max(HERO_NAME_MAX)
    .regex(/^[\p{L}\p{M}' -]+$/u)
    .optional(),
  ageGroup: z.enum(['6-8', '9-10', '11-12']) satisfies z.ZodType<AgeGroupId>,
});
export type StartDemoSession = z.infer<typeof StartDemoSession>;

/** One stored turn as the transcript shows it. */
export type TranscriptTurn = {
  round: number;
  actions: { heroId: string; text: string }[];
  narration: string;
  choices: { text: string; icon: string }[];
};

/** `POST /api/demo/sessions` and `GET /api/demo/session`. A pending roll is in `state.checks`. */
export type DemoSessionView = {
  heroId: string; // the visitor's hero; the other one is the AI companion
  companionId: string;
  state: PlayerGame;
  transcript: TranscriptTurn[];
  turnInFlight: boolean;
};
