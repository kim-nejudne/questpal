import type { PlayerGame } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { chipText } from '../../../components/event-chip';
import { chipFor, sheetKeyOf, type ToolEvent } from './chips';

// Only the fields the chips read.
const state = {
  heroes: [
    { id: 'wren', name: 'Wren' },
    { id: 'bramble', name: 'Bramble' },
  ],
  campaign: {
    items: [{ id: 'rope', name: 'Rope' }],
    archetypes: [{ moves: [{ id: 'shield-up', name: 'Shield Up!' }] }],
    monsters: [{ id: 'goblin', name: 'Goblin' }],
    locations: [{ id: 'gate', name: 'Goblin Gate' }],
    npcs: [{ id: 'baker', name: 'Pip the Baker' }],
  },
  combat: { monsters: [{ id: 'm1', monsterId: 'goblin' }] },
} as unknown as PlayerGame;

const ev = (event: Record<string, unknown>): ToolEvent => ({
  type: 'tool_event',
  tool: 'x',
  event: event as ToolEvent extends { event: infer E } ? E : never,
});
const text = (e: ToolEvent) => {
  const chip = chipFor(e, state, 'wren');
  return chip && chipText(chip);
};

describe('chipFor', () => {
  it('shows the viewer’s own changes without a name, and a friend’s with theirs', () => {
    expect(text(ev({ type: 'gold_changed', heroId: 'wren', delta: 5, gold: 5 }))).toBe('Gold +5');
    expect(text(ev({ type: 'damaged', heroId: 'bramble', amount: 2, hp: 8 }))).toBe('Bramble HP −2'); // prettier-ignore
    expect(text(ev({ type: 'healed', heroId: 'wren', amount: 3, hp: 9 }))).toBe('HP +3');
    expect(text(ev({ type: 'token_awarded', heroId: 'wren', reason: 'brave', tokens: 2 }))).toBe('Hero Token +1'); // prettier-ignore
    expect(text(ev({ type: 'item_given', heroId: 'wren', itemId: 'rope' }))).toBe('Rope +1');
    expect(text(ev({ type: 'move_used', heroId: 'bramble', moveId: 'shield-up' }))).toBe('Bramble: Shield Up! used'); // prettier-ignore
  });

  it('writes a roll as the engine’s numbers, never the target', () => {
    const roll = ev({ type: 'check_resolved', heroId: 'wren', stat: 'quick', d20: 14, total: 17, target: 10, success: true }); // prettier-ignore
    expect(text(roll)).toBe('14 + 3 Quick = 17 · Success!');
    expect(text(roll)).not.toContain('10');
  });

  it('names monsters and found places from the state sent with the event', () => {
    expect(text(ev({ type: 'monster_hurt', monsterId: 'm1', amount: 3, condition: 'Wobbly' }))).toBe('Goblin HP −3'); // prettier-ignore
    expect(text(ev({ type: 'revealed', kind: 'location', id: 'gate' }))).toBe('New place: Goblin Gate'); // prettier-ignore
    expect(text(ev({ type: 'revealed', kind: 'npc', id: 'baker' }))).toBe('New friend: Pip the Baker'); // prettier-ignore
  });

  it('shows a rejection in the engine’s kid-safe words', () => {
    const e: ToolEvent = { type: 'tool_event', tool: 'change_gold', rejected: 'over_chapter_gold_budget', reason: 'No magic gold. The rules say no!' }; // prettier-ignore
    expect(chipFor(e, state, 'wren')).toEqual({ type: 'reject', message: 'No magic gold. The rules say no!' }); // prettier-ignore
  });

  it('has no chip for markers the story or sheet already shows', () => {
    expect(chipFor(ev({ type: 'round_started', round: 2 }), state, 'wren')).toBeNull();
    expect(chipFor(ev({ type: 'party_moved', from: 'a', locationId: 'gate' }), state, 'wren')).toBeNull(); // prettier-ignore
  });
});

describe('sheetKeyOf', () => {
  it('glows only the viewer’s own HP, gold and tokens', () => {
    expect(sheetKeyOf({ type: 'gold', amount: 5 })).toBe('gold');
    expect(sheetKeyOf({ type: 'hp', amount: -2, hero: 'Bramble' })).toBeNull();
    expect(sheetKeyOf({ type: 'map', place: 'New place: Gate' })).toBeNull();
  });
});
