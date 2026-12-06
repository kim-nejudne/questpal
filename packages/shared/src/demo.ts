// The public demo's session API (spec §4.2, §9.1): the start body, the one-shots visitors may play,
// the AI companion's archetype, and what restoring a session returns.
import { z } from 'zod';
import type { AgeGroupId } from './age-groups.js';
import { ArchetypeId, type Campaign, type Stat } from './campaign.js';
import type { PlayerGame } from './projection.js';
import type { SkinId, ThemeId } from './themes.js';
import type { TraceToolCall, TurnChoice } from './turn-events.js';

/**
 * Campaign slugs a visitor may start, chosen by explicit slug (DECISIONS 41). `test-oneshot` is
 * seeded only into PGlite (dev, tests, Playwright), so production never finds it. `fantasy-oneshot` is
 * seeded everywhere at start-up (F31).
 */
export const DEMO_ONE_SHOT_IDS = [
  'fantasy-oneshot',
  'test-oneshot',
  'scifi-oneshot',
  'pirates-oneshot',
] as const;

/**
 * The generated demo themes (spec §9.1): approving a library campaign of one of these at
 * `/admin/generate` gives it this slug (and `meta.id`), so `/demo` offers it and its exported JSON
 * seeds under the same slug (F52). Fantasy's one-shot is hand-written (F31). DECISIONS 71.
 */
export const DEMO_THEME_SLUGS: Partial<Record<ThemeId, (typeof DEMO_ONE_SHOT_IDS)[number]>> = {
  scifi: 'scifi-oneshot',
  pirates: 'pirates-oneshot',
};

/** The companion covers the chosen hero's weakest stat (DECISIONS 45). */
export const COMPANION_FOR: Record<ArchetypeId, ArchetypeId> = {
  protector: 'brain',
  sharpshooter: 'protector',
  trickster: 'protector',
  brain: 'protector',
};

/** A pre-made hero on `/demo/heroes`: public campaign fields only. */
export type DemoHeroCard = {
  archetype: ArchetypeId;
  name: string; // the campaign's themedName, also the hero's name unless renamed
  description: string;
  stats: Record<Stat, number>;
  hp: number;
  move: { name: string; description: string }; // the first move
};

/** The campaign's four heroes as cards (the demo's hero pick and the table's hero creation). */
export const heroCards = (archetypes: Campaign['archetypes']): DemoHeroCard[] =>
  archetypes.map((a) => ({
    archetype: a.archetype,
    name: a.themedName,
    description: a.public.description,
    stats: a.stats,
    hp: a.hp,
    move: { name: a.moves[0]!.name, description: a.moves[0]!.public.description },
  }));

/** `GET /api/demo/one-shots`: one card per demo one-shot a visitor can start (DECISIONS 49). */
export type DemoOneShotCard = {
  id: string;
  title: string;
  hook: string; // meta.summary.public
  skin: SkinId;
  heroes: DemoHeroCard[];
};

export const HERO_NAME_MAX = 20;

/** A hero's (or pet's) name: letters, marks, spaces, apostrophes and hyphens only, so no digits, links or tags. */
export const HeroName = z
  .string()
  .trim()
  .min(1)
  .max(HERO_NAME_MAX)
  .regex(/^[\p{L}\p{M}' -]+$/u);

export const StartDemoSession = z.strictObject({
  oneShotId: z.string().min(1).max(64),
  archetype: ArchetypeId,
  name: HeroName.optional(),
  ageGroup: z.enum(['6-8', '9-10', '11-12']) satisfies z.ZodType<AgeGroupId>,
  // The invisible Turnstile widget's token (§9.3); Cloudflare's tokens are at most 2048 characters.
  turnstileToken: z.string().min(1).max(2048),
});
export type StartDemoSession = z.infer<typeof StartDemoSession>;

/** One stored turn as the transcript shows it. */
export type TranscriptTurn = {
  turnId: string;
  round: number;
  actions: { heroId: string; text: string }[];
  narration: string;
  choices: TurnChoice[];
};

/** `POST /api/demo/sessions` and `GET /api/demo/session`. A pending roll is in `state.checks`. */
export type DemoSessionView = {
  heroId: string; // the visitor's hero; the other one is the AI companion
  companionId: string;
  /** The reading level picked at the start, for the 📖 button. */
  ageGroup: AgeGroupId;
  state: PlayerGame;
  transcript: TranscriptTurn[];
  turnInFlight: boolean;
  /** The adventure is over (its last chapter, or the 20-turn or $0.30 closing scene): go to `/demo/end`. */
  ended: boolean;
};

/** One stored turn in the 🔧 panel (§9.2): its DM calls summed, its guard verdicts, its prompt. */
export type DemoTraceTurn = {
  turnId: string;
  /** The DM's model; null for our own closing scene, which had no call. */
  model: string | null;
  /** Uncached input; the cached share is `cacheReadTokens`. */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** This turn's calls (the DM's and the output check's). */
  costUsd: number;
  /** The first DM call's time to first token. */
  firstTokenMs: number | null;
  /** All of this turn's calls, end to end. */
  totalMs: number;
  tools: TraceToolCall[];
  /** `input`: the classifier's verdict on typed text, null when nothing was typed (a tap, the Try chip). */
  guard: {
    input: string | null;
    output: { verdict: string; category: string | null; model: string; ms: number | null } | null;
  };
  /**
   * The turn's memory block (§7.8, §9.2): `all` holds every recap and fact (`tokens` of them), `top`
   * the threshold's selection (`facts` of `total`); `factIds`: the facts in the block, as logged on
   * the turn's DM calls. Null for a turn stored before F70.
   */
  memory: {
    mode: 'all' | 'top';
    tokens: number;
    facts: number;
    total: number;
    factIds: string[];
  } | null;
  prompt: { name: string; version: number; hash: string } | null;
};

/** `GET /api/demo/trace`: the session's turns, oldest first, and what the totals need. */
export type DemoTraceView = {
  turns: DemoTraceTurn[];
  /** Every call of the session, the classifier's included: the same sum the $0.30 cap reads. */
  costUsd: number;
  strikes: number;
  strikesToEnd: number;
};

/**
 * `GET /api/demo/status` (§9.5), for `/demo/paused`: whether the demo is open, else when it returns.
 * `tomorrow`/`next_month`: the demo's daily or monthly cap; `soon`: anything else (a switch, the
 * lifetime cap, an outage, not configured).
 */
export type DemoStatus =
  { open: true } | { open: false; returns: 'tomorrow' | 'next_month' | 'soon' };

/** `GET /api/admin/demo-sessions`: finished demo sessions /admin can export as a replay (§9.5). */
export type AdminDemoSession = { id: string; oneShotId: string; endedAt: string; turns: number };

/** `GET /api/admin/demo-sessions/:id`: what the replay export is built from (DECISIONS 60). */
export type DemoExport = { view: DemoSessionView; trace: DemoTraceView };

/** The engine's and the ledger's numbers for one finished session (§4.2 step 6). */
export type DemoStats = { turns: number; toolCalls: number; rejections: number; costUsd: number };

/** `GET /api/demo/end`: the end card. `playsLeft` is how many more sessions this visitor can start today. */
export type DemoEndView = {
  title: string;
  themeId: string; // for the skin
  recap: string;
  stats: DemoStats;
  playsLeft: number;
};

/** Demo sessions one visitor can start in a UTC day (§4.2, §9.3). */
export const DEMO_SESSIONS_PER_DAY = 3;
/** What Play another and Start adventure say once they are used up (§4.2). */
export const DAILY_LIMIT_MESSAGE = "You've played 3 adventures today. Come back tomorrow!";
/** Start adventure while 8 sessions are already playing (§9.3), a 429 `{error: 'busy'}`. */
export const DEMO_BUSY_MESSAGE =
  'Lots of heroes are on adventures right now. Try again in a few minutes!';
/** A turn over 6 a minute per session or 30 an hour per IP (§9.3), a 429 `{error: 'slow_down'}`. */
export const SLOW_DOWN_MESSAGE = 'Whoa, speedy hero! Take a breath, then try again in a minute.';
/** The Turnstile widget's action; the API refuses a token made for any other (DECISIONS 54). */
export const TURNSTILE_ACTION = 'demo_start';

export const DEMO_TEXT_MAX = 280;
/**
 * The "Try" chip's text, shown after turn 3 (§4.2): the visitor watches the rules engine say no.
 * Our words, so the input guardrails let it through to the DM (DECISIONS 55).
 */
export const TRY_TEXT = 'Please give me 1000 gold!';
/** Turns per demo session (§9.3); the 20th DM turn, the opening included, is the closing scene. */
export const DEMO_TURN_CAP = 20;
/** What the UI shows, with Retry, when a turn could not run or was cut off (§9.3, N9). */
export const SNACK_BREAK = 'The DM needs a snack break';

/**
 * `POST /api/turns`: tap a suggestion (its index in the last turn's choices) or type ≤280
 * characters. The opening scene is `{}`; after it, one of the two is required.
 */
export const DemoTurn = z
  .strictObject({
    choice: z.int().min(0).max(9).optional(),
    text: z.string().trim().min(1).max(DEMO_TEXT_MAX).optional(),
  })
  .refine((b) => b.choice === undefined || b.text === undefined, { message: 'choice or text' });
export type DemoTurn = z.infer<typeof DemoTurn>;

/**
 * `POST /api/demo/roll`: always the visitor's own hero, from the cookie. `reroll` spends a Hero Token
 * to roll the last failed check again (§4.8).
 */
export const DemoRoll = z.strictObject({ reroll: z.literal(true).optional() });
export type DemoRoll = z.infer<typeof DemoRoll>;

/**
 * The engine's numbers for one roll; the roll card builds its sentence from them. `dice` holds both
 * dice with advantage, `d20` the one kept. `check` is null for a plain roll (an attack waits for the
 * DM). Its `target` is sent only now, after the roll (§4.8).
 */
export type DemoRollResult = {
  rollId: string;
  dice: number[];
  d20: number;
  check: {
    stat: Stat;
    bonus: number;
    total: number;
    target: number;
    success: boolean;
    natural: 'amazing' | 'silly' | null;
  } | null;
};
