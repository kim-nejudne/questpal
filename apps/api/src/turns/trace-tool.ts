// A DM tool call as the 🔧 panel shows it (§9.2), for the stream's `trace` and `GET /api/demo/trace`.
import { REJECTIONS, type GameEvent } from '@questpal/rules';
import { projectEvent, type PlayerEvent, type TraceToolCall } from '@questpal/shared';
import { DM_TOOL_INPUTS } from '../dm/tools.js';

export type ToolOutcome =
  { ok: true; events: GameEvent[] } | { ok: false; code: string; message: string };

// Tool arguments the 🔧 panel may show, by value: only from a call that passed Zod (so enums are
// enums and numbers are numbers), hero ids only of this party, and ids of places and things only
// once the engine accepted the call, so a rejected guess never names an undiscovered place. Free
// text (`reason`, `source`, memory notes), `end_turn`'s choices and its check never go.
const VALUE_ARGS = new Set(['stat', 'difficulty', 'advantage', 'delta', 'amount', 'outcome', 'lever', 'type', 'kind']); // prettier-ignore
const HERO_ARGS = new Set(['heroId', 'heroIds', 'targetHeroId']);
const ACCEPTED_ARGS = new Set(['targetId', 'targetIds', 'monsterId', 'itemId', 'moveId', 'encounterId', 'locationId', 'chapterId', 'id']); // prettier-ignore
function publicArgs(
  input: unknown,
  outcome: ToolOutcome,
  party: Set<string>,
): Record<string, unknown> {
  const valid = outcome.ok || Object.hasOwn(REJECTIONS, outcome.code);
  if (!valid || typeof input !== 'object' || input === null) return {};
  return Object.fromEntries(
    Object.entries(input).filter(
      ([k, v]) =>
        VALUE_ARGS.has(k) ||
        (HERO_ARGS.has(k) && [v].flat().every((id) => party.has(id as string))) ||
        (outcome.ok && ACCEPTED_ARGS.has(k)),
    ),
  );
}

/** A tool name the model made up is model text: players see `unknown_tool` instead. */
export const toolName = (name: string) =>
  Object.hasOwn(DM_TOOL_INPUTS, name) ? name : 'unknown_tool';

/** One call for players: its public args, the engine's events as they see them, or the rejection. */
export function traceTool(
  call: { name: string; input: unknown },
  outcome: ToolOutcome,
  party: Set<string>,
): TraceToolCall {
  const args = publicArgs(call.input, outcome, party);
  if (outcome.ok) {
    const events = outcome.events
      .map((e) => projectEvent(e, 'public'))
      .filter((e): e is PlayerEvent => e !== null);
    return { name: toolName(call.name), args, ok: true, events };
  }
  const reason = Object.hasOwn(REJECTIONS, outcome.code)
    ? REJECTIONS[outcome.code as keyof typeof REJECTIONS]
    : undefined;
  return { name: toolName(call.name), args, ok: false, code: outcome.code, ...(reason && { reason }) }; // prettier-ignore
}

/** The stored `llm_calls.tool_calls` result (DECISIONS 37) back as an outcome. */
export function storedOutcome(result: unknown): ToolOutcome {
  if (Array.isArray(result)) return { ok: true, events: result as GameEvent[] };
  const code = (result as { rejected?: unknown } | null)?.rejected;
  return { ok: false, code: typeof code === 'string' ? code : 'unknown', message: '' };
}
