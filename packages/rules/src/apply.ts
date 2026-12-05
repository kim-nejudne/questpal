// apply(state, command, rng): the one door every state change goes through (spec §7.6).
// Checks and health here; combat in combat.ts, moves and device actions in moves.ts, items, gold and
// tokens in economy.ts; travel, chapters and level-up in progress.ts.
import { AGE_GROUPS, GENTLE_STEP, type Stat } from '@questpal/shared';
import {
  applyCombat,
  hurtHero,
  moveOnIfGone,
  type CombatCommand,
  type CombatEvent,
} from './combat.js';
import { applyEconomy, type EconomyCommand, type EconomyEvent } from './economy.js';
import {
  applyMove,
  checkResult,
  gainHp,
  healHero,
  type MoveCommand,
  type MoveEvent,
} from './moves.js';
import { applyProgress, type ProgressCommand, type ProgressEvent } from './progress.js';
import type { Rng } from './rng.js';
import type { GameState, HeroState } from './state.js';

export type HealSource =
  | { kind: 'potion'; itemId: string; fromHeroId?: string } // fromHeroId defaults to the healed hero
  | { kind: 'move'; heroId: string; moveId: string }
  | { kind: 'npc'; npcId: string; amount: number | 'd6' };

export type Command =
  | {
      type: 'request_check';
      heroIds: string[];
      stat: Stat;
      difficulty: 'easy' | 'normal' | 'hard';
      reason: string;
      // SPEC-QUESTION: §7.5 has no advantage input; the Handbook grants it for great ideas and teamwork (DECISIONS 32).
      advantage?: boolean;
      /**
       * "Extra gentle" strictness (§10.1): set by the API from the kids' profiles, never by the DM
       * (its tool schema has no such field); targets drop GENTLE_STEP (DECISIONS 87).
       */
      gentle?: boolean;
    }
  | { type: 'roll'; heroId: string }
  | { type: 'resolve_check'; heroId: string; rollId: string }
  | { type: 'apply_damage'; targetId: string; amount: number; source: string }
  | { type: 'heal'; heroId: string; source: HealSource }
  | { type: 'help_up'; heroId: string }
  | { type: 'rest'; kind: 'short' | 'long' }
  | CombatCommand
  | MoveCommand
  | EconomyCommand
  | ProgressCommand;

// SPEC-QUESTION: `reason` and `source` are DM free text; the projection (F13) must drop or output-check them (DECISIONS 32).
export type GameEvent =
  | {
      type: 'check_requested';
      checkId: string;
      heroId: string;
      stat: Stat;
      difficulty: 'normal' | 'hard';
      target: number;
      advantage: boolean;
      reason: string;
    }
  | { type: 'rolled'; rollId: string; heroId: string; dice: number[]; d20: number }
  | {
      type: 'check_resolved';
      checkId: string | null; // null for an easy check, which never waits for a roll
      heroId: string;
      stat: Stat;
      rollId: string | null;
      d20: number | null;
      total: number | null;
      target: number | null;
      success: boolean;
      natural: 'amazing' | 'silly' | null; // natural 20 / natural 1 (Handbook)
    }
  | { type: 'damaged'; heroId: string; amount: number; hp: number; source: string }
  | { type: 'knocked_out'; heroId: string }
  | { type: 'party_down'; outcome: 'rescued_or_captured'; heroIds: string[] }
  | { type: 'healed'; heroId: string; amount: number; hp: number; source: string }
  | { type: 'item_used'; heroId: string; itemId: string }
  | { type: 'move_used'; heroId: string; moveId: string; usesLeft: number | null }
  | { type: 'helped_up'; heroId: string; hp: number }
  | { type: 'rested'; kind: 'short' | 'long'; movesReset: boolean }
  | CombatEvent
  | MoveEvent
  | EconomyEvent
  | ProgressEvent;

// Stable codes the evals and the 🔧 panel match, each with a sentence safe to show a kid.
export const REJECTIONS = {
  unknown_hero: "We can't find that hero.",
  hero_knocked_out: 'That hero is knocked out. A friend can help them up first!',
  no_check_pending: 'There is nothing to roll for right now.',
  unknown_roll: "We can't find that roll.",
  not_your_roll: 'That roll belongs to another hero.',
  roll_already_used: 'That roll was already used. Each roll counts once!',
  roll_already_made: 'You already rolled for this. One roll each time!',
  not_this_check: 'That roll was for something else.',
  bad_amount: 'That number does not work here.',
  damage_over_hazard_max: 'That is too much damage for this part of the story.',
  not_knocked_out: 'That hero is already up and ready!',
  already_full_hp: 'That hero is already at full health!',
  item_not_owned: "That hero doesn't have that item.",
  not_a_healing_potion: "That item can't heal.",
  unknown_move: "That hero doesn't know that move.",
  not_a_healing_move: "That move can't heal.",
  no_uses_left: 'That move is used up. Rest to get it back!',
  unknown_npc: 'That friend is not in this story.',
  npc_not_friendly: 'Only a friend can heal a hero.',
  heal_too_big: 'That is too much healing at once.',
  in_combat: "You can't rest in the middle of a fight!",
  not_in_combat: 'There is no fight going on right now.',
  already_in_combat: 'A fight is already going on!',
  unknown_encounter: "We can't find that fight.",
  encounter_not_here: 'That fight belongs to another part of the story.',
  not_your_turn: 'Wait for your turn!',
  unknown_monster: "We can't find that monster.",
  monster_not_fighting: 'That monster is not in the fight anymore.',
  cant_be_hurt: "Attacks can't hurt that one. Try something else!",
  already_reinforced: 'Only one extra monster can join each fight.',
  no_reinforce_in_boss: 'No extra monsters can join a boss fight.',
  monster_needed: 'Say which monster.',
  no_such_mechanic: "That trick doesn't work on this monster.",
  monsters_still_fighting: 'Some monsters are still in the fight!',
  bad_target: "That move can't be used on that.",
  move_already_ready: 'That move is already ready!',
  move_doesnt_fit: "That move doesn't help with this.",
  roll_first: 'Roll the die first!',
  already_advantage: 'You already have advantage!',
  nothing_to_reroll: 'There is no roll to try again.',
  no_tokens: 'That hero has no Hero Tokens.',
  no_potion: 'That hero has no potion.',
  unknown_item: 'That item is not in this story.',
  not_in_loot: 'That treasure is not in this part of the story.',
  over_chapter_gold_budget: 'No magic gold. The rules say no!',
  not_enough_gold: 'Not enough gold.',
  not_in_shop: "The shop doesn't sell that.",
  no_shop_here: 'There is no shop here.',
  token_too_soon: 'That hero just got a Hero Token. Wait a little!',
  no_travel_in_combat: "You can't leave in the middle of a fight!",
  unknown_location: 'That place is not in this story.',
  not_connected: "You can't get there from here.",
  nothing_to_reveal: "We can't find that in this story.",
  adventure_over: 'The adventure is already over!',
  not_this_chapter: 'That is not the chapter we are in.',
  no_level_up: 'That hero has no level-up to choose.',
  bad_choice: "That choice doesn't work here.",
  not_a_rest_move: 'Only a once-per-rest move can get an extra use.',
  bad_note: 'That note is too long or empty.',
  unknown_entity: "We can't find who or what that note is about.",
} as const;
export type RejectionCode = keyof typeof REJECTIONS;

export type ApplyResult =
  { state: GameState; events: GameEvent[] } | { rejected: RejectionCode; reason: string };

const reject = (code: RejectionCode) => ({ rejected: code, reason: REJECTIONS[code] });

export function apply(state: GameState, command: Command, rng: Rng): ApplyResult {
  // Deep-copy everything but the campaign, which is read-only and large.
  const { campaign, ...rest } = state;
  const s: GameState = { ...structuredClone(rest), campaign };
  const events: GameEvent[] = [];
  const nextId = (prefix: string) => `${prefix}${++s.seq}`;
  const hero = (id: string) => s.heroes.find((h) => h.id === id);
  const done = () => ({ state: s, events });

  switch (command.type) {
    case 'request_check': {
      const heroes: HeroState[] = [];
      for (const id of command.heroIds) {
        const h = hero(id);
        if (!h) return reject('unknown_hero');
        if (h.hp === 0) return reject('hero_knocked_out');
        heroes.push(h);
      }
      if (heroes.length === 0) return reject('unknown_hero');
      for (const h of heroes) {
        delete s.lastFailed[h.id]; // a new check ends the chance to reroll the last one
        if (command.difficulty === 'easy') {
          // Easy: it just happens. No roll (Handbook).
          delete s.pendingChecks[h.id];
          events.push({
            type: 'check_resolved',
            checkId: null,
            heroId: h.id,
            stat: command.stat,
            rollId: null,
            d20: null,
            total: null,
            target: null,
            success: true,
            natural: null,
          });
          continue;
        }
        const check = {
          checkId: nextId('c'),
          stat: command.stat,
          difficulty: command.difficulty,
          target:
            AGE_GROUPS[s.ageGroup].difficulty[command.difficulty] -
            (command.gentle ? GENTLE_STEP : 0),
          advantage: command.advantage ?? false,
          reason: command.reason,
        };
        s.pendingChecks[h.id] = { ...check, rollId: null };
        events.push({ type: 'check_requested', heroId: h.id, ...check });
      }
      return done();
    }

    case 'roll': {
      const h = hero(command.heroId);
      if (!h) return reject('unknown_hero');
      if (h.hp === 0) return reject('hero_knocked_out');
      const check = s.pendingChecks[h.id];
      const c = s.combat;
      if (check) {
        // One roll per check, so nobody can roll again and keep the best one.
        if (check.rollId) return reject('roll_already_made');
      } else {
        // No check waiting: an attack roll, one per hero on their own turn (DECISIONS 33).
        if (!c) return reject('no_check_pending');
        if (c.order[c.turn] !== h.id) return reject('not_your_turn');
        if (c.attackRollId) return reject('roll_already_made');
      }
      // Advantage: roll two d20s and keep the higher one.
      const dice = (check ? check.advantage : c!.attackAdvantage) ? [rng(20), rng(20)] : [rng(20)];
      const rollId = nextId('r');
      const d20 = Math.max(...dice);
      s.rolls[rollId] = { heroId: h.id, dice, d20, used: false };
      if (check) check.rollId = rollId;
      else c!.attackRollId = rollId;
      events.push({ type: 'rolled', rollId, heroId: h.id, dice, d20 });
      return done();
    }

    case 'resolve_check': {
      const h = hero(command.heroId);
      if (!h) return reject('unknown_hero');
      if (h.hp === 0) return reject('hero_knocked_out');
      const roll = s.rolls[command.rollId];
      if (!roll) return reject('unknown_roll');
      if (roll.heroId !== h.id) return reject('not_your_roll');
      if (roll.used) return reject('roll_already_used');
      const check = s.pendingChecks[h.id];
      if (!check) return reject('no_check_pending');
      if (check.rollId !== command.rollId) return reject('not_this_check');
      roll.used = true;
      delete s.pendingChecks[h.id];
      const result = checkResult(h, check, roll.d20);
      // A failed check can be rerolled with a Hero Token until the next round (DECISIONS 34).
      if (result.type === 'check_resolved' && !result.success) s.lastFailed[h.id] = check;
      events.push(result);
      return done();
    }

    case 'apply_damage': {
      const h = hero(command.targetId);
      if (!h) return reject('unknown_hero'); // monsters take damage through resolve_attack
      if (h.hp === 0) return reject('hero_knocked_out');
      if (!Number.isInteger(command.amount) || command.amount < 1) return reject('bad_amount');
      if (command.amount > hazardMax(s)) return reject('damage_over_hazard_max');
      hurtHero(s, h, command.amount, command.source, events);
      moveOnIfGone(s, events); // a hero knocked out on their own turn loses it
      return done();
    }

    case 'heal': {
      const code = healHero(s, command.heroId, command.source, rng, events);
      return code ? reject(code) : done();
    }

    case 'help_up': {
      const h = hero(command.heroId);
      if (!h) return reject('unknown_hero');
      if (h.hp > 0) return reject('not_knocked_out');
      h.hp = 1;
      events.push({ type: 'helped_up', heroId: h.id, hp: 1 });
      return done();
    }

    case 'rest': {
      if (s.combat) return reject('in_combat');
      for (const h of s.heroes) {
        // Snack break: heal one d6. Sleep at an inn: heal all and get once-per-rest moves back.
        if (h.hp < h.hpMax)
          gainHp(h, command.kind === 'long' ? h.hpMax : rng(6), `${command.kind}_rest`, events);
        if (command.kind === 'long')
          for (const m of h.moves) if (m.usage === 'per-rest') m.used = 0;
      }
      events.push({ type: 'rested', kind: command.kind, movesReset: command.kind === 'long' });
      return done();
    }

    case 'start_combat':
    case 'resolve_attack':
    case 'monster_attack':
    case 'adjust_encounter':
    case 'trigger_mechanic':
    case 'next_turn':
    case 'end_combat': {
      const code = applyCombat(s, command, rng, events);
      return code ? reject(code) : done();
    }

    case 'use_move':
    case 'arm_shield_up':
    case 'spend_token':
    case 'drink_potion': {
      const code = applyMove(s, command, rng, events);
      return code ? reject(code) : done();
    }

    case 'give_item':
    case 'remove_item':
    case 'change_gold':
    case 'buy_item':
    case 'award_token':
    case 'begin_round': {
      const code = applyEconomy(s, command, events);
      return code ? reject(code) : done();
    }

    case 'move_party':
    case 'reveal':
    case 'complete_chapter':
    case 'choose_level_up':
    case 'remember': {
      const code = applyProgress(s, command, events);
      return code ? reject(code) : done();
    }
  }
}

// The most a single hazard may hurt one hero: the boss damage ceiling of this chapter's band,
// 2 + chapter number (DECISIONS 30, 32).
export function hazardMax(state: GameState): number {
  const chapter = state.campaign.chapters.find((c) => c.id === state.chapterId);
  return 2 + (chapter?.number ?? 1);
}
