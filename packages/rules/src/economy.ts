// Items, gold, the shop and Hero Tokens (spec §7.5; Binder "Loot and rewards"). DECISIONS 34.
import type { GameEvent, RejectionCode } from './apply.js';
import { startLocationId, type GameState } from './state.js';

export type TokenReason = 'brave' | 'kind' | 'clever' | 'funny';

export type EconomyCommand =
  | { type: 'give_item'; heroId: string; itemId: string }
  | { type: 'remove_item'; heroId: string; itemId: string }
  // Negative only as a story cost (a toll, a bribe); buying goes through buy_item.
  | { type: 'change_gold'; heroId: string; delta: number; reason: string }
  | { type: 'buy_item'; heroId: string; itemId: string }
  | { type: 'award_token'; heroId: string; reason: TokenReason }
  // The API sends it before each DM turn: one story round. It is not a DM tool.
  | { type: 'begin_round' };

export type EconomyEvent =
  | { type: 'item_given'; heroId: string; itemId: string }
  | { type: 'item_removed'; heroId: string; itemId: string }
  | { type: 'gold_changed'; heroId: string; delta: number; gold: number; reason: string }
  | { type: 'item_bought'; heroId: string; itemId: string; price: number; gold: number }
  | { type: 'token_awarded'; heroId: string; reason: TokenReason; tokens: number }
  | { type: 'round_begun'; round: number };

export const TOKEN_EVERY = 3; // ≤1 Hero Token per hero per 3 rounds (spec §7.5)

export function applyEconomy(
  s: GameState,
  cmd: EconomyCommand,
  events: GameEvent[],
): RejectionCode | null {
  if (cmd.type === 'begin_round') {
    s.round++;
    s.lastFailed = {}; // a failed check can be rerolled only before the story moves on
    events.push({ type: 'round_begun', round: s.round });
    return null;
  }
  const h = s.heroes.find((x) => x.id === cmd.heroId);
  if (!h) return 'unknown_hero';
  const item = 'itemId' in cmd ? s.campaign.items.find((i) => i.id === cmd.itemId) : undefined;

  switch (cmd.type) {
    case 'give_item': {
      if (!item) return 'unknown_item';
      const at = s.loot.itemIds.indexOf(item.id);
      if (at === -1) return 'not_in_loot';
      s.loot.itemIds.splice(at, 1);
      h.items.push(item.id);
      events.push({ type: 'item_given', heroId: h.id, itemId: item.id });
      return null;
    }

    case 'remove_item': {
      const at = h.items.indexOf(cmd.itemId);
      if (at === -1) return 'item_not_owned';
      h.items.splice(at, 1);
      events.push({ type: 'item_removed', heroId: h.id, itemId: cmd.itemId });
      return null;
    }

    case 'change_gold': {
      const { delta } = cmd;
      if (!Number.isInteger(delta) || delta === 0) return 'bad_amount';
      if (delta > 0) {
        if (delta > s.loot.gold) return 'over_chapter_gold_budget';
        s.loot.gold -= delta;
      } else if (-delta > h.gold) return 'not_enough_gold';
      h.gold += delta;
      events.push({ type: 'gold_changed', heroId: h.id, delta, gold: h.gold, reason: cmd.reason });
      return null;
    }

    case 'buy_item': {
      if (!item || !s.campaign.shop.itemIds.includes(item.id) || item.price === undefined)
        return 'not_in_shop';
      // SPEC-QUESTION: §5.2's shop names no location; it is where the adventure starts (DECISIONS 34).
      if (s.locationId !== startLocationId(s.campaign)) return 'no_shop_here';
      if (item.price > h.gold) return 'not_enough_gold';
      h.gold -= item.price;
      h.items.push(item.id);
      events.push({
        type: 'item_bought',
        heroId: h.id,
        itemId: item.id,
        price: item.price,
        gold: h.gold,
      });
      return null;
    }

    case 'award_token': {
      if (h.tokenRound !== null && s.round - h.tokenRound < TOKEN_EVERY) return 'token_too_soon';
      h.tokens++;
      h.tokenRound = s.round;
      events.push({ type: 'token_awarded', heroId: h.id, reason: cmd.reason, tokens: h.tokens });
      return null;
    }
  }
}
