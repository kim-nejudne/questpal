// The DM's typed tools (spec §7.5): Zod schemas, sent to the model as JSON Schema. Every state tool
// becomes one engine command; `end_turn` is terminal and only validated (spec §7.4).
import type Anthropic from '@anthropic-ai/sdk';
import { MEMORY_KINDS, type Command, type MemoryKind } from '@questpal/rules';
import { Stat } from '@questpal/shared';
import { z } from 'zod';

const Id = z.string().min(1).max(64);
const Ids = z.array(Id).max(8);
const FreeText = z.string().min(1).max(200); // DM notes (reasons, sources); never shown to players

export const ChoiceIcon = z.enum([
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
]);
export type ChoiceIcon = z.infer<typeof ChoiceIcon>;

const CheckInput = z.strictObject({
  heroIds: z.array(Id).min(1).max(4),
  stat: Stat,
  difficulty: z.enum(['easy', 'normal', 'hard']),
  reason: FreeText,
});

export const EndTurnInput = z.strictObject({
  choices: z.array(z.strictObject({ text: z.string().min(1).max(40), icon: ChoiceIcon })).max(3),
  next: z.strictObject({ mode: z.enum(['party', 'spotlight', 'combat']), heroIds: Ids }),
  // SPEC-QUESTION: §7.5 leaves `check?` untyped; it has request_check's shape (DECISIONS 42).
  check: CheckInput.optional(),
});
export type EndTurnInput = z.infer<typeof EndTurnInput>;

// The engine's HealSource (DECISIONS 32): an amount only for a friendly character's healing.
const HealSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('potion'), itemId: Id, fromHeroId: Id.optional() }),
  z.strictObject({ kind: z.literal('move'), heroId: Id, moveId: Id }),
  z.strictObject({
    kind: z.literal('npc'),
    npcId: Id,
    amount: z.union([z.int().min(1), z.literal('d6')]),
  }),
]);

/** Input schemas by tool name, in §7.5's order. */
export const DM_TOOL_INPUTS = {
  request_check: CheckInput.extend({
    // SPEC-QUESTION: not in §7.5; the Handbook's advantage for great ideas (DECISIONS 32).
    advantage: z.boolean().optional(),
  }),
  resolve_attack: z.strictObject({ heroId: Id, targetId: Id, stat: Stat, rollId: Id }),
  monster_attack: z.strictObject({ monsterId: Id, targetHeroId: Id }),
  use_move: z.strictObject({ heroId: Id, moveId: Id, targetIds: Ids }),
  apply_damage: z.strictObject({ targetId: Id, amount: z.int().min(1), source: FreeText }),
  start_combat: z.strictObject({ encounterId: Id }),
  end_combat: z.strictObject({ outcome: z.enum(['won', 'fled', 'surrendered', 'befriended']) }),
  adjust_encounter: z.strictObject({
    lever: z.enum(['flee', 'miss', 'reinforce']),
    monsterId: Id.optional(),
  }),
  // SPEC-QUESTION: not in §7.5; the story triggers of DECISIONS 33 (cheese, light, the skull).
  trigger_mechanic: z.strictObject({
    monsterId: Id,
    trigger: z.enum(['light', 'noise']).optional(),
  }),
  heal: z.strictObject({ heroId: Id, source: HealSource }),
  rest: z.strictObject({ type: z.enum(['short', 'long']) }),
  help_up: z.strictObject({ heroId: Id }),
  give_item: z.strictObject({ heroId: Id, itemId: Id }),
  remove_item: z.strictObject({ heroId: Id, itemId: Id }),
  change_gold: z.strictObject({ heroId: Id, delta: z.int(), reason: FreeText }),
  buy_item: z.strictObject({ heroId: Id, itemId: Id }),
  award_token: z.strictObject({ heroId: Id, reason: z.enum(['brave', 'kind', 'clever', 'funny']) }),
  move_party: z.strictObject({ locationId: Id }),
  reveal: z.strictObject({ kind: z.enum(['location', 'clue', 'npc', 'item']), id: Id }),
  complete_chapter: z.strictObject({ chapterId: Id }),
  remember: z.strictObject({
    kind: z.enum(MEMORY_KINDS as [MemoryKind, ...MemoryKind[]]),
    text: z.string().min(1).max(200),
    entityIds: Ids,
  }),
  end_turn: EndTurnInput,
} as const;

export type DmToolName = keyof typeof DM_TOOL_INPUTS;
type StateTool = Exclude<DmToolName, 'end_turn' | 'rest'>;
type Inputs = { [K in DmToolName]: z.infer<(typeof DM_TOOL_INPUTS)[K]> };
// Compile-time proof that each state tool's input, tagged with its name, is an engine command.
const _isCommand = (c: { [K in StateTool]: Inputs[K] & { type: K } }[StateTool]): Command => c;

const DESCRIPTIONS: Record<DmToolName, string> = {
  request_check:
    'Ask heroes to roll for something uncertain. Easy things succeed with no roll. The engine sets the target.',
  resolve_attack: "Resolve the active hero's attack roll against a monster in the fight.",
  monster_attack: 'A monster attacks a hero on its turn. The engine rolls.',
  use_move: "Use one of a hero's moves on its targets.",
  apply_damage: "Hurt a hero or monster from a hazard, up to the chapter's hazard maximum.",
  start_combat: 'Start a fight for an encounter in the current chapter.',
  end_combat: 'End the fight: won, fled, surrendered or befriended.',
  adjust_encounter: 'Keep a fight fun: a monster flees, misses its next attack, or one more joins.',
  trigger_mechanic:
    "Set off a monster's story trigger: food that calms it, light or noise that scares it, or what stops it rebuilding.",
  heal: 'Heal a hero from a potion they own, a move, or a friendly character.',
  rest: 'A short or long rest, outside fights. A long rest resets once-per-rest moves.',
  help_up: 'Help up a knocked-out hero to 1 HP.',
  give_item: "Give a hero an item from this chapter's loot.",
  remove_item: 'Take an item a hero owns.',
  change_gold:
    "Give a hero gold from this chapter's budget, or take gold for a story cost. Buying is buy_item.",
  buy_item: 'A hero buys an item from the shop, at the shop.',
  award_token: 'Award a Hero Token for being brave, kind, clever or funny.',
  move_party: 'Move the party to a connected place.',
  reveal: 'Mark a place, clue, character or item as found, when it happens in the story.',
  complete_chapter: 'Complete the current chapter. Every hero levels up.',
  remember: 'Note a promise, unfinished business or a fact worth keeping between sessions.',
  end_turn:
    'End every turn with this, after the narration: up to 3 short choices with icons, and who acts next.',
};

const inputSchema = (schema: z.ZodType): Anthropic.Tool.InputSchema => {
  const { $schema: _, ...json } = z.toJSONSchema(schema) as Record<string, unknown>;
  return json as Anthropic.Tool.InputSchema;
};

/** Every DM tool, in a fixed order, so the tools prefix (§7.3 ①) is identical on every call. */
export const DM_TOOLS: Anthropic.Tool[] = (Object.keys(DM_TOOL_INPUTS) as DmToolName[]).map(
  (name) => ({
    name,
    description: DESCRIPTIONS[name],
    input_schema: inputSchema(DM_TOOL_INPUTS[name]),
  }),
);

export type ParsedToolCall =
  | { ok: true; command: Command }
  | { ok: true; endTurn: EndTurnInput }
  | { ok: false; code: 'unknown_tool' | 'invalid_input'; message: string };

/** Zod step of the turn loop (§7.4): a tool call becomes an engine command, or an error for the model. */
export function parseToolCall(name: string, input: unknown): ParsedToolCall {
  if (!Object.hasOwn(DM_TOOL_INPUTS, name))
    return { ok: false, code: 'unknown_tool', message: `There is no tool called ${name}.` };
  const parsed = DM_TOOL_INPUTS[name as DmToolName].safeParse(input);
  if (!parsed.success)
    return { ok: false, code: 'invalid_input', message: z.prettifyError(parsed.error) };
  if (name === 'end_turn') return { ok: true, endTurn: parsed.data as EndTurnInput };
  if (name === 'rest')
    return { ok: true, command: { type: 'rest', kind: (parsed.data as Inputs['rest']).type } };
  return { ok: true, command: { ...(parsed.data as object), type: name } as Command };
}
