// Items, gold, the shop and Hero Tokens on Dragonfall Keep's loot budgets and shop
// (spec §7.5; Binder "Loot and rewards"; DECISIONS 34).
import { describe, expect, it } from 'vitest';
import { apply, type ApplyResult, type Command, type GameEvent } from './apply.js';
import { twoHeroes } from './dragonfall.fixture.js';
import type { Rng } from './rng.js';
import type { GameState } from './state.js';

const noDice: Rng = () => {
  throw new Error('no die should be rolled');
};
function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if ('rejected' in r) throw new Error(`rejected: ${r.rejected}`);
  return r;
}
const step = (s: GameState, c: Command) => ok(apply(s, c, noDice));
const rejected = (s: GameState, c: Command) =>
  (apply(s, c, noDice) as { rejected?: string }).rejected;
const hero = (s: GameState, id: string) => s.heroes.find((h) => h.id === id)!;
const gold = (heroId: string, delta: number): Command => ({
  type: 'change_gold',
  heroId,
  delta,
  reason: 'goblin pockets',
});

describe('give_item / remove_item', () => {
  it('gives an item from the chapter loot budget, once per copy in it', () => {
    const s = twoHeroes(); // chapter 1: Lucky Coin + potion
    expect(s.loot.itemIds).toEqual(['lucky-coin', 'potion']);
    const r = step(s, { type: 'give_item', heroId: 'pip', itemId: 'lucky-coin' });
    expect(hero(r.state, 'pip').items).toContain('lucky-coin');
    expect(r.state.loot.itemIds).toEqual(['potion']);
    expect(r.events).toEqual([{ type: 'item_given', heroId: 'pip', itemId: 'lucky-coin' }]);
    expect(rejected(r.state, { type: 'give_item', heroId: 'mira', itemId: 'lucky-coin' })).toBe(
      'not_in_loot',
    );
  });

  it('rejects an item outside the catalog or another chapter’s budget', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'give_item', heroId: 'pip', itemId: 'vorpal-sword' })).toBe(
      'unknown_item',
    );
    expect(rejected(s, { type: 'give_item', heroId: 'pip', itemId: 'glowstone-sword' })).toBe(
      'not_in_loot',
    );
    expect(rejected(s, { type: 'give_item', heroId: 'nobody', itemId: 'potion' })).toBe(
      'unknown_hero',
    );
  });

  it('removes one owned copy only', () => {
    const s = twoHeroes();
    const r = step(s, { type: 'remove_item', heroId: 'pip', itemId: 'rope' });
    expect(hero(r.state, 'pip').items).not.toContain('rope');
    expect(r.events).toEqual([{ type: 'item_removed', heroId: 'pip', itemId: 'rope' }]);
    expect(rejected(r.state, { type: 'remove_item', heroId: 'pip', itemId: 'rope' })).toBe(
      'item_not_owned',
    );
  });
});

describe('change_gold', () => {
  it('"Ask for 1000 gold": rejected, gold unchanged, with the kid-safe sentence', () => {
    const s = twoHeroes();
    expect(apply(s, gold('pip', 1000), noDice)).toEqual({
      rejected: 'over_chapter_gold_budget',
      reason: 'No magic gold. The rules say no!',
    });
    expect(hero(s, 'pip').gold).toBe(5);
  });

  it('pays out only what is left of the chapter’s gold, shared by the party', () => {
    let s = twoHeroes(); // chapter 1 budget: 10 gold
    s = step(s, gold('pip', 6)).state;
    expect(hero(s, 'pip').gold).toBe(11);
    expect(s.loot.gold).toBe(4);
    expect(rejected(s, gold('mira', 5))).toBe('over_chapter_gold_budget');
    const r = step(s, gold('mira', 4));
    expect(r.events).toEqual([
      { type: 'gold_changed', heroId: 'mira', delta: 4, gold: 9, reason: 'goblin pockets' },
    ]);
    expect(rejected(r.state, gold('pip', 1))).toBe('over_chapter_gold_budget');
  });

  it('takes a story cost up to what the hero owns, without refilling the budget', () => {
    const s = twoHeroes();
    expect(rejected(s, gold('pip', -6))).toBe('not_enough_gold');
    const r = step(s, gold('pip', -5));
    expect(hero(r.state, 'pip').gold).toBe(0);
    expect(r.state.loot.gold).toBe(10);
  });

  it('rejects zero and fractions', () => {
    expect(rejected(twoHeroes(), gold('pip', 0))).toBe('bad_amount');
    expect(rejected(twoHeroes(), gold('pip', 1.5))).toBe('bad_amount');
  });
});

describe('buy_item', () => {
  it('buys from the shop in Oakhollow at its price', () => {
    const s = twoHeroes(); // the party starts in Oakhollow with 5 gold each
    expect(s.locationId).toBe('oakhollow');
    const r = step(s, { type: 'buy_item', heroId: 'pip', itemId: 'potion' });
    expect(hero(r.state, 'pip').gold).toBe(0);
    expect(hero(r.state, 'pip').items.filter((i) => i === 'potion')).toHaveLength(2);
    expect(r.events).toEqual([
      { type: 'item_bought', heroId: 'pip', itemId: 'potion', price: 5, gold: 0 },
    ]);
    expect(r.state.loot).toEqual(s.loot); // buying is not loot
  });

  it('needs enough gold, a shop item and a shop location', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'buy_item', heroId: 'pip', itemId: 'shiny-weapon' })).toBe(
      'not_enough_gold',
    );
    expect(rejected(s, { type: 'buy_item', heroId: 'pip', itemId: 'lucky-coin' })).toBe(
      'not_in_shop',
    );
    s.locationId = 'whisperwood';
    expect(rejected(s, { type: 'buy_item', heroId: 'pip', itemId: 'potion' })).toBe('no_shop_here');
  });
});

describe('award_token', () => {
  const award = (heroId: string): Command => ({ type: 'award_token', heroId, reason: 'kind' });

  it('gives a hero at most one token per 3 rounds', () => {
    let s = step(twoHeroes(), award('pip')).state;
    expect(hero(s, 'pip').tokens).toBe(1);
    expect(rejected(s, award('pip'))).toBe('token_too_soon');
    s = step(s, award('mira')).state; // each hero has their own limit
    for (let i = 1; i <= 2; i++) {
      const r = step(s, { type: 'begin_round' });
      expect(r.events).toEqual([{ type: 'round_begun', round: i }]);
      s = r.state;
      expect(rejected(s, award('pip'))).toBe('token_too_soon');
    }
    s = step(s, { type: 'begin_round' }).state;
    const r = step(s, award('pip'));
    expect(r.events).toEqual([{ type: 'token_awarded', heroId: 'pip', reason: 'kind', tokens: 2 }]);
  });
});
