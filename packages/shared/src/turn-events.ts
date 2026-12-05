// What a DM turn streams to players (spec §7.4, §7.13): `narration`, `tool_event`, `state`, `trace`,
// `done`. Every payload is already the player projection: no DM text, monster HP or hidden place.
import type { PlayerEvent, PlayerGame } from './projection.js';

export type TurnChoice = { text: string; icon: string };

/** One tool call as the 🔧 panel shows it (§9.2): its name, the arguments players may see, the result. */
export type TraceToolCall = {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** The engine's or the validator's rejection code. */
  code?: string;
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
  /** Demo only: the turn could not finish; the UI shows the message with Retry. */
  | { type: 'error'; error: 'snack_break' | 'paused'; message: string };
