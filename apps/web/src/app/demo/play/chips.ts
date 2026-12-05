// Event chips for `/demo/play` (spec §4.8, DESIGN.md "Event chip"): one projected engine event (or a
// rejection) → the chip it shows, named from the state that came with it (DECISIONS 50).
import type {
  DemoRollResult,
  PlayerEvent,
  PlayerGame,
  Stat,
  TurnStreamEvent,
} from '@questpal/shared';
import type { EventChipProps } from '../../../components/event-chip';

export type ToolEvent = Extract<TurnStreamEvent, { type: 'tool_event' }>;
/** The sheet-bar value a chip changes (only for the viewer's own hero). */
export type SheetKey = 'hp' | 'gold' | 'token';

export const STAT: Record<Stat, string> = { strong: 'Strong', quick: 'Quick', clever: 'Clever' };
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * The chip for one `tool_event`, or null for events players see only through the sheet or the
 * story (round and turn markers, moves, rests, level-ups). `state` is the one sent right after the
 * event, so a just-found place already has its name.
 */
export function chipFor(e: ToolEvent, state: PlayerGame, viewerId: string): EventChipProps | null {
  if ('rejected' in e) return { type: 'reject', message: e.reason };
  const ev: PlayerEvent = e.event;
  const c = state.campaign;
  const heroId = str(ev.heroId);
  // The name only when it isn't the viewer's own hero (I-2).
  const who = heroId && heroId !== viewerId ? { hero: state.heroes.find((h) => h.id === heroId)?.name ?? 'A friend' } : {}; // prettier-ignore
  const itemName = (id: unknown) => c.items.find((i) => i.id === id)?.name ?? 'Something';
  switch (ev.type) {
    case 'damaged':
      return { type: 'hp', amount: -num(ev.amount), ...who };
    case 'healed':
      return { type: 'hp', amount: num(ev.amount), ...who };
    case 'gold_changed':
      return { type: 'gold', amount: num(ev.delta), ...who };
    case 'token_awarded':
      return { type: 'token', amount: 1, ...who };
    case 'token_spent':
      return { type: 'token', amount: -1, ...who };
    case 'item_bought':
    case 'item_given':
      return { type: 'item', item: itemName(ev.itemId), amount: 1, ...who };
    case 'item_removed':
      return { type: 'item', item: itemName(ev.itemId), amount: -1, ...who };
    case 'move_used': {
      const move = c.archetypes.flatMap((a) => a.moves).find((m) => m.id === ev.moveId);
      return { type: 'move', move: move?.name ?? 'A move', icon: 'sparkles', ...who };
    }
    case 'check_resolved':
    case 'attack_resolved': {
      if (ev.d20 === null || ev.total === null) return null;
      const hit = ev.type === 'check_resolved' ? ev.success === true : ev.hit === true;
      const outcome = ev.type === 'check_resolved' ? (hit ? 'Success!' : 'Not this time') : hit ? 'Hit!' : 'Miss!'; // prettier-ignore
      return {
        type: 'dice',
        roll: num(ev.d20),
        bonus: { value: num(ev.total) - num(ev.d20), stat: STAT[ev.stat as Stat] ?? 'Bonus' },
        outcome,
        ...who,
      };
    }
    case 'monster_hurt': {
      const fighter = state.combat?.monsters.find((m) => m.id === ev.monsterId);
      const id = fighter?.monsterId ?? ev.monsterId;
      const name = c.monsters.find((m) => m.id === id)?.name ?? 'The monster';
      return { type: 'hp', amount: -num(ev.amount), hero: name };
    }
    case 'revealed': {
      const id = ev.id;
      if (ev.kind === 'location')
        return { type: 'map', place: `New place: ${c.locations.find((l) => l.id === id)?.name ?? 'somewhere new'}` }; // prettier-ignore
      if (ev.kind === 'npc')
        return { type: 'map', place: `New friend: ${c.npcs.find((n) => n.id === id)?.name ?? 'someone'}` }; // prettier-ignore
      if (ev.kind === 'clue') return { type: 'map', place: 'New clue!' };
      if (ev.kind === 'item') return { type: 'map', place: `Found: ${itemName(id)}` };
      return null;
    }
    default:
      return null;
  }
}

/** Which sheet-bar value glows for this chip: the viewer's own HP, gold or tokens. */
export function sheetKeyOf(chip: EventChipProps): SheetKey | null {
  if (chip.type !== 'hp' && chip.type !== 'gold' && chip.type !== 'token') return null;
  return chip.hero ? null : chip.type;
}

/** The 🎲 chip a roll card becomes: the same words as a check's chip from the stream. */
export function rollChip(r: DemoRollResult): EventChipProps {
  if (!r.check) return { type: 'dice', roll: r.d20, outcome: 'Rolled' };
  return {
    type: 'dice',
    roll: r.d20,
    bonus: { value: r.check.bonus, stat: STAT[r.check.stat] },
    outcome: r.check.success ? 'Success!' : 'Not this time',
  };
}
