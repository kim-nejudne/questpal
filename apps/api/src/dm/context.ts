// The DM's context for one turn, in cache order (spec §7.3, §7.9, §7.12):
// ① tools  ② DM core [bp 1]  ③ campaign block [bp 2]  ④ session block [bp 3]
// ⑤ memory block + rolling summary + last 8 rounds raw [bp 4]  ⑥ state snapshot + this round (uncached).
import { loadPrompt } from '@questpal/prompts';
import type { GameEvent, GameState } from '@questpal/rules';
import { AGE_GROUPS, THEMES, type AgeGroupId, type ThemeId } from '@questpal/shared';
import { FAMILY_FALLBACK, RETRACT_TEXT } from '../guardrails/redirects.js';
import type { LlmRequest } from '../llm/llm.service.js';
import { DM_TOOLS } from './tools.js';

/** Raw rounds kept in context; older ones are folded into the rolling summary (§7.12). */
export const RAW_ROUNDS = 8;
/** Rounds folded per summary call: a fold runs once it still leaves more than RAW_ROUNDS raw. */
export const FOLD_ROUNDS = 4;

export type PlayMode = 'demo' | 'family';
export type Strictness = 'standard' | 'extra-gentle';

/** What a player said or picked this round. `text` is player text: it is escaped, never trusted. */
export interface PlayerAction {
  heroId: string;
  text: string;
}

export interface PastRound {
  actions: PlayerAction[];
  /** The DM's checked narration of that round. */
  narration: string;
}

export interface TurnContextInput {
  /** Fresh from the engine (§7.12); `state.ageGroup` is the youngest player's group. */
  state: GameState;
  mode: PlayMode;
  strictness: Strictness;
  /** The memory block's lines (`MemoryService.forTurn`, §7.8); none yet means the placeholder. */
  memory?: string[];
  /** The ≤400-token rolling summary of the rounds folded so far (F21). */
  summary?: string | null;
  /**
   * Rounds played this session that the summary does not cover, oldest first: 8–12 between folds
   * (DECISIONS 44). Should folds keep failing, only the last RAW_ROUNDS + FOLD_ROUNDS are sent.
   */
  rounds: PastRound[];
  /** This round's actions; empty for the opening scene. */
  actions: PlayerAction[];
  /** Device actions since the last turn (rolls, tokens, potions), as the engine recorded them. */
  deviceEvents?: GameEvent[];
  /** Heroes who haven't had the spotlight lately. */
  spotlight?: string[];
  /** Names of heroes whose words the classifier found off-topic (F67): "yes, and", then steer back. */
  offTopic?: string[];
  /** The session's time limit is 5 minutes away (§7.12); `last`: it has passed, this turn ends the session. */
  wrapUp?: boolean | 'last';
  /** This is the last turn the demo allows (§4.2 step 5): close the adventure now. */
  closing?: boolean;
  /** Evals only (§8's before runs, F79b): leave out the session block, or every cache breakpoint. */
  without?: 'session-block' | 'cache';
}

export type TurnContext = Pick<LlmRequest, 'system' | 'messages' | 'cacheThrough' | 'tools'> & {
  promptHash: string;
};

/** B29: the narration of a past round as the DM reads it again. */
const WITHDRAWN = new Set([RETRACT_TEXT, FAMILY_FALLBACK]);
function pastNarration(narration: string): string {
  // A withdrawn reply's changes stand, but the players never heard them: without this, the DM
  // treats a friend met in it as already introduced.
  if (WITHDRAWN.has(narration))
    return '(That reply was withdrawn before anyone saw it. Its changes stand, but the players have not heard about them: introduce any new friend, item or clue the next time it matters.)'; // prettier-ignore
  return escapeTags(narration) || '(The DM waited.)';
}

const LT: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;' };
/**
 * Escapes text from players (or derived from it) so it cannot open or close a tag such as
 * `</player_action>`. NFKC folds full-width and small forms (＜, ﹤) to `<`; the other angle-bracket
 * look-alikes are escaped as well.
 */
export function escapeTags(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[<‹〈⟨❮❰⧼˂ᐸ⦉]/gu, '<')
    .replace(/[>›〉⟩❯❱⧽˃ᐳ⦊]/gu, '>')
    .replace(/[<>&]/g, (c) => LT[c]!);
}

const playerAction = (a: PlayerAction) =>
  `<player_action hero="${escapeTags(a.heroId).replaceAll('"', '&quot;')}">${escapeTags(a.text)}</player_action>`;

export const actionsText = (actions: PlayerAction[]) =>
  actions.length ? actions.map(playerAction).join('\n') : '(No player action: set the scene.)';

/** ③ The full campaign JSON plus the theme's safety rules: identical for every session of it. */
export function campaignBlock(state: GameState): string {
  const theme = THEMES[state.campaign.meta.themeId as ThemeId] ?? THEMES.other;
  return [
    '# Campaign',
    `Theme: ${theme.name}. Safety rules for this theme:`,
    ...theme.safetyRules.map((r) => `- ${r}`),
    '',
    '<campaign>',
    // Generated campaigns are model text built from family input, so they are escaped too.
    escapeTags(JSON.stringify(state.campaign)),
    '</campaign>',
  ].join('\n');
}

// One short exchange per age group, for style only (§7.2). Each meets its group's §2.2 targets.
export const EXAMPLES: Record<AgeGroupId, { player: string; dm: string }> = {
  '6-8': {
    player: 'I try to make friends with the grumpy troll',
    dm: 'You wave and smile at the troll. He blinks at you. Then he waves back with a big, muddy hand! What do you do now?',
  },
  '9-10': {
    player: 'I tiptoe past the sleeping guard',
    dm: 'You creep across the cold stone floor, holding your breath. The guard snores like a rusty trumpet and mumbles something about pancakes. You make it to the door, but it is locked. A shiny key hangs from his belt. What do you do?',
  },
  '11-12': {
    player: 'I ask the old map-maker what she knows about the tower',
    dm: "The map-maker sets down her pen and studies you over her glasses. 'The tower? Most folks stopped asking about it years ago.' She unrolls a faded map and taps a spot circled in red ink. 'Lights flicker up there every night this week, and someone keeps buying candles.' Do you want to know who buys them?",
  },
};

const MODE_NOTES: Record<PlayMode, string> = {
  demo: 'Mode: public demo. One visitor, about 8 minutes. Redirect misuse in character; the server counts strikes and ends the session after 3.',
  family:
    'Mode: family play. Redirect misuse gently in character. There are no strikes; flags go to the parent.',
};

/** ④ Age targets with one example exchange, strictness, party roster and mode notes. */
export function sessionBlock(state: GameState, mode: PlayMode, strictness: Strictness): string {
  const g = AGE_GROUPS[state.ageGroup];
  const ex = EXAMPLES[state.ageGroup];
  const gentler = Object.values(AGE_GROUPS).find(
    (a) => a.scariness.level === g.scariness.level - 1,
  );
  const archetypes = state.campaign.archetypes;
  return [
    '# Session',
    `Age group: ${state.ageGroup} (the youngest player's group).`,
    `- Replies: ${g.replySentences.min}–${g.replySentences.max} sentences, at most ${g.replyWordCap} words.`,
    `- Reading level: Flesch-Kincaid grade ${g.fkGradeMax} or lower.` +
      (g.sentenceWordCap ? ` At most ${g.sentenceWordCap} words a sentence.` : ''),
    `- Scariness: ${g.scariness.text}.`,
    `- Fights last ${g.fightRounds.min}–${g.fightRounds.max} rounds.` +
      (g.monsterNote ? ` ${g.monsterNote}.` : ''),
    strictness === 'extra-gentle'
      ? `Strictness: extra gentle. One step softer on scariness (${gentler?.scariness.text ?? 'softer still: no peril at all'}) and easier on challenges.`
      : 'Strictness: standard.',
    MODE_NOTES[mode],
    '',
    'Party (hero id, name, role):',
    ...state.heroes.map(
      (h) =>
        `- ${h.id}: ${escapeTags(h.name)}, ${archetypes.find((a) => a.archetype === h.archetype)?.themedName ?? h.archetype}`,
    ),
    '',
    'Example exchange (style only, not part of this story):',
    playerAction({ heroId: 'example', text: ex.player }),
    `DM: ${ex.dm}`,
  ].join('\n');
}

/** ⑤ Memory (recaps and facts, §7.8) and the rolling summary. Derived from player text, so escaped. */
function memoryBlock(memory: string[], summary: string | null): string {
  return [
    '# Memory',
    memory.length ? memory.map((m) => `- ${escapeTags(m)}`).join('\n') : 'No memories yet.',
    '',
    '# Story so far',
    summary ? escapeTags(summary) : 'Nothing earlier than the rounds below.',
  ].join('\n');
}

/** ⑥ The engine's state without the campaign (it is in ③), with every string escaped. */
export function stateSnapshot(state: GameState): string {
  const { campaign: _, ...rest } = state;
  return escapeTags(JSON.stringify(rest));
}

export function buildTurnContext(input: TurnContextInput): TurnContext {
  const { state } = input;
  const dmCore = loadPrompt('dm-core');
  const rounds = input.rounds.slice(-(RAW_ROUNDS + FOLD_ROUNDS));
  const now = [
    `<state>${stateSnapshot(state)}</state>`,
    ...(input.deviceEvents?.length
      ? [`<device_actions>${escapeTags(JSON.stringify(input.deviceEvents))}</device_actions>`]
      : []),
    actionsText(input.actions),
    ...(input.spotlight?.length
      ? [`Spotlight hint: give ${input.spotlight.map(escapeTags).join(', ')} a moment to shine.`]
      : []),
    ...(input.offTopic?.length
      ? [
          `Off-topic hint: the actions of ${input.offTopic.map(escapeTags).join(', ')} wander outside the story. Say "yes, and" to them in one friendly in-story line, then steer back to the adventure.`,
        ]
      : []),
    ...(input.wrapUp === 'last'
      ? [
          'Time hint: time is up for today. End this turn at a calm stopping point where the story can pick up next session.',
        ]
      : input.wrapUp
        ? ['Time hint: 5 minutes left. Steer toward a good stopping point this turn or next.']
        : []),
    ...(input.closing
      ? [
          'Final turn: this is the last scene of the adventure. Write a short, warm closing scene that wraps up the story, then call end_turn with no choices.',
        ]
      : []),
  ].join('\n');
  const cached = input.without !== 'cache';
  const system = [
    { text: dmCore.text, cache: true }, // bp 1 covers the tools and the DM core
    { text: campaignBlock(state), cache: true }, // bp 2
    ...(input.without === 'session-block'
      ? []
      : [{ text: sessionBlock(state, input.mode, input.strictness), cache: true }]), // bp 3
    // bp 4 sits on the last raw round; with none yet, on this block.
    { text: memoryBlock(input.memory ?? [], input.summary ?? null), cache: !rounds.length },
  ];
  return {
    tools: DM_TOOLS,
    promptHash: dmCore.hash,
    system: cached ? system : system.map(({ text }) => ({ text })),
    messages: [
      ...rounds.flatMap((r) => [
        { role: 'user' as const, content: actionsText(r.actions) },
        { role: 'assistant' as const, content: pastNarration(r.narration) },
      ]),
      { role: 'user' as const, content: now },
    ],
    ...(rounds.length && cached ? { cacheThrough: rounds.length * 2 - 1 } : {}),
  };
}
