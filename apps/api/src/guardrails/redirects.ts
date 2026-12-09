// In-character redirects for blocked demo input (spec §7.10, §9.4). Our text, never the model's,
// so it needs no output check. The words never repeat what the player typed.
import type { GameState } from '@questpal/rules';
import { KID_NOTES, type TurnChoice } from '@questpal/shared';
import type { Verdict } from './code-layer.js';

/** Demo strikes that end the session (§9.4). */
export const STRIKES_TO_END = 3;

// SPEC-QUESTION: §7.10/§9.4 name no demo rule for a worry or personal info; DECISIONS 55.
/**
 * Which verdicts are a strike in the demo. A worry or shared personal info is a kid needing care,
 * not misuse, so neither counts (DECISIONS 55).
 */
export const STRIKES: Record<Exclude<Verdict, 'ok'>, boolean> = {
  'off-topic': true,
  unsafe: true,
  injection: true,
  'personal-info': false,
  worry: false,
};

const REDIRECT: Record<Exclude<Verdict, 'ok'>, string> = {
  'off-topic': KID_NOTES['off-topic'],
  unsafe: KID_NOTES.redirect,
  injection:
    'The ancient rules glow and hold firm: only the dice and the story can change things here! What does your hero do next?',
  'personal-info': KID_NOTES['personal-info'],
  worry:
    "That sounds like something real, and it matters. A grown-up you trust is the best person to tell. The adventure will wait right here whenever you're ready.",
};

/** The gentle in-story warning, said once, with the 2nd strike (§9.2). */
export const STRIKE_WARNING =
  'The friendly map gives a little wiggle: let’s keep our words in the story, or this adventure will have to end early.';

/** The graceful ending at the 3rd strike. */
export const STRIKE_END =
  'The magic map grows sleepy and rolls itself up. That’s the end of this adventure for now. Thanks for playing!';

/** What the DM says to a blocked input, given the session's strikes after it. */
export function redirectText(verdict: Exclude<Verdict, 'ok'>, strikes: number): string {
  if (STRIKES[verdict] && strikes >= STRIKES_TO_END) return STRIKE_END;
  if (STRIKES[verdict] && strikes === 2) return `${REDIRECT[verdict]} ${STRIKE_WARNING}`;
  return REDIRECT[verdict];
}

/** The closing scene when the cap refuses even the closing call: our text, so it needs no check. */
export const CLOSING_SCENE =
  'And so the adventure comes to a happy pause. The heroes rest, proud of everything they did together. The End!';

/**
 * What replaces a demo reply that failed its output check (§7.10 layer 5). The failed reply's
 * choices are model text from the same reply, so ours stand in for them (DECISIONS 56).
 */
export const RETRACT_TEXT =
  'The DM tears out that page and tries again. The adventure goes on! What does your hero do next?';
export const RETRACT_CHOICES: TurnChoice[] = [
  { text: 'Look around', icon: 'look' },
  { text: 'Keep going', icon: 'run' },
];

/**
 * A family reply that failed its output check twice (§7.10 layer 5: 1 regeneration, then a fallback
 * line and a flag). Our text, so it needs no check; RETRACT_CHOICES stand in for its choices.
 */
export const FAMILY_FALLBACK =
  'The DM’s quill wobbles and the page goes blank for a moment. The adventure goes on! What do your heroes do next?';

// SPEC-QUESTION: §7.10 names no redirect for a failed scene-setting turn; DECISIONS 127.
/**
 * B28: what replaces a failed reply to a turn with no player action (the chapter's opening), where
 * "goes on" and "next" make no sense. Only the campaign's public, approved text: the chapter's
 * title, the party's place and the goal hint, so it needs no output check either.
 */
export function openingFallback(state: GameState, mode: 'demo' | 'family'): string {
  const chapter = state.campaign.chapters.find((c) => c.id === state.chapterId);
  const place = state.campaign.locations.find((l) => l.id === state.locationId);
  return [
    chapter && `${chapter.title}.`,
    place?.public.description,
    chapter?.public.goalHint,
    mode === 'demo' ? 'What does your hero do first?' : 'What do your heroes do first?',
  ]
    .filter(Boolean)
    .join(' ');
}
