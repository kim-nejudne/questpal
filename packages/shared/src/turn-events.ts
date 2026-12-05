// What a DM turn streams to players (spec §7.4, §7.13): `narration`, `tool_event`, `state`, `trace`,
// `done`. Every payload is already the player projection: no DM text, monster HP or hidden place.
import type { PlayerEvent, PlayerGame } from './projection.js';

/** The icon a DM choice carries (§7.5 `end_turn`); the UI maps each to one bundled icon. */
export const CHOICE_ICONS = [
  'sneak',
  'talk',
  'fight',
  'look',
  'run',
  'help',
  'magic',
  'item',
  'shop',
  'rest',
  'other',
] as const;
export type ChoiceIcon = (typeof CHOICE_ICONS)[number];

export type TurnChoice = { text: string; icon: ChoiceIcon };

/** One tool call as the 🔧 panel shows it (§9.2): its name, the arguments players may see, the result. */
export type TraceToolCall = {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** The engine's or the validator's rejection code. */
  code?: string;
  /** The engine's kid-safe sentence for `code` (none for the validator's codes). */
  reason?: string;
  /** An accepted call's engine events, as players see them. */
  events?: PlayerEvent[];
};

export type TurnStreamEvent =
  | { type: 'narration'; text: string }
  | { type: 'tool_event'; tool: string; event: PlayerEvent }
  | { type: 'tool_event'; tool: string; rejected: string; reason: string }
  | { type: 'state'; state: PlayerGame }
  | {
      type: 'trace';
      llmCallId: string;
      model: string;
      inputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      outputTokens: number;
      costUsd: number;
      promptHash: string;
      tools: TraceToolCall[];
    }
  | {
      type: 'done';
      turnId: string;
      choices: TurnChoice[];
      next: { mode: 'party' | 'spotlight' | 'combat'; heroIds: string[] };
      /** The adventure ended with this turn (its last chapter, or a cap's closing scene). */
      ended?: true;
    }
  /**
   * Demo only: the typed text was blocked by the input guardrails before the DM saw it. `message` is
   * our in-character redirect; `choices` are the last turn's again. Nothing was stored.
   */
  | { type: 'redirect'; message: string; choices: TurnChoice[]; ended?: true }
  /**
   * Demo only: the streamed reply failed its output check (§7.10). The UI removes its text and shows
   * `message` (our safe redirect) with "The DM rewrote that."; `done` follows with safe choices.
   */
  | { type: 'retract'; message: string }
  /** Demo only: the turn could not finish; the UI shows the message with Retry. */
  | { type: 'error'; error: 'snack_break' | 'paused'; message: string };
