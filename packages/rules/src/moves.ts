// Archetype moves and the device actions: use_move, arm_shield_up, spend_token, drink_potion
// (spec §7.5, §4.6; Handbook "Hero Tokens" and the class moves). Decisions are in DECISIONS 34.
import type { Stat } from '@questpal/shared';
import type { GameEvent, HealSource, RejectionCode } from './apply.js';
import { attack, endTurn, hurtMonster, spendMove } from './combat.js';
import type { Rng } from './rng.js';
import type { GameState, HeroState, PendingCheck } from './state.js';

export type MoveCommand =
  // targetIds: hero IDs for a heal, monster instance IDs for damage; empty for moves on yourself.
  | { type: 'use_move'; heroId: string; moveId: string; targetIds: string[] }
  | { type: 'arm_shield_up'; heroId: string }
  | { type: 'spend_token'; heroId: string; use: 'advantage' | 'reroll' }
  | { type: 'drink_potion'; heroId: string };

export type MoveEvent =
  | { type: 'move_ready'; heroId: string; moveId: string } // armed; spent when the attack hits
  | { type: 'shield_up'; heroId: string }
  | { type: 'advantage_gained'; heroId: string; source: string }
  | { type: 'rerolled'; heroId: string; rollId: string; dice: number[]; d20: number }
  | { type: 'token_spent'; heroId: string; use: 'advantage' | 'reroll'; tokens: number };

export function applyMove(
  s: GameState,
  cmd: MoveCommand,
  rng: Rng,
  events: GameEvent[],
): RejectionCode | null {
  const h = s.heroes.find((x) => x.id === cmd.heroId);
  if (!h) return 'unknown_hero';
  if (h.hp === 0) return 'hero_knocked_out';
  const c = s.combat;
  // In a fight only the hero whose turn it is acts (spec §4.6).
  if (c && c.order[c.turn] !== h.id) return 'not_your_turn';

  switch (cmd.type) {
    case 'arm_shield_up': {
      const move = h.moves.find((m) => moveSpec(s, h, m.id)?.effect.type === 'autoMiss');
      if (!move) return 'unknown_move';
      return useMove(s, h, move.id, [], rng, events);
    }
    case 'use_move':
      return useMove(s, h, cmd.moveId, cmd.targetIds, rng, events);

    case 'spend_token': {
      if (h.tokens < 1) return 'no_tokens';
      const code =
        cmd.use === 'advantage'
          ? gainAdvantage(s, h, 'token', null, events)
          : reroll(s, h, rng, events);
      if (code) return code;
      h.tokens--;
      events.push({ type: 'token_spent', heroId: h.id, use: cmd.use, tokens: h.tokens });
      return null;
    }

    case 'drink_potion': {
      // The hero's first healing potion; drinking it is the hero's one thing this turn.
      const itemId = h.items.find((id) => {
        const item = s.campaign.items.find((i) => i.id === id);
        return item?.kind === 'potion' && item.effect.type === 'heal';
      });
      if (!itemId) return 'no_potion';
      const code = healHero(s, h.id, { kind: 'potion', itemId }, rng, events);
      if (code) return code;
      endTurn(s, events);
      return null;
    }
  }
}

function moveSpec(s: GameState, h: HeroState, moveId: string) {
  return s.campaign.archetypes
    .find((a) => a.archetype === h.archetype)
    ?.moves.find((m) => m.id === moveId);
}

// Runs one move's TypedEffect. Moves that hurt monsters end the turn, as an attack does; the rest
// leave it to the API's next_turn (DECISIONS 33, 34).
function useMove(
  s: GameState,
  h: HeroState,
  moveId: string,
  targetIds: string[],
  rng: Rng,
  events: GameEvent[],
): RejectionCode | null {
  const move = h.moves.find((m) => m.id === moveId);
  const spec = moveSpec(s, h, moveId);
  if (!move || !spec) return 'unknown_move';
  if (move.usage !== 'any' && move.used >= move.max) return 'no_uses_left';
  const c = s.combat;
  const e = spec.effect;
  // Monster targets: distinct, fighting, and hurtable.
  const monsters = () => {
    if (!c) return 'not_in_combat' as const;
    if (new Set(targetIds).size !== targetIds.length) return 'bad_target' as const;
    const list = [];
    for (const id of targetIds) {
      const m = c.monsters.find((x) => x.id === id);
      if (!m) return 'unknown_monster' as const;
      if (m.status !== 'active') return 'monster_not_fighting' as const;
      if (s.campaign.monsters.find((x) => x.id === m.monsterId)!.behavior.invulnerable)
        return 'cant_be_hurt' as const;
      list.push(m);
    }
    return list;
  };
  const selfOnly = targetIds.every((id) => id === h.id);

  switch (e.type) {
    case 'heal': {
      if (targetIds.length !== 1) return 'bad_target';
      return healHero(s, targetIds[0]!, { kind: 'move', heroId: h.id, moveId }, rng, events);
    }

    case 'extraDamageDice':
    case 'damageBonus': {
      // Mighty Swing, Surprise Strike: armed for this turn's attack. `unseen` is the DM's call.
      const list = monsters();
      if (typeof list === 'string') return list;
      if (list.length > 1) return 'bad_target';
      if (c!.boost) return 'move_already_ready';
      c!.boost =
        e.type === 'damageBonus'
          ? { moveId, dice: 0, bonus: e.amount }
          : { moveId, dice: e.dice, bonus: 0 };
      events.push({ type: 'move_ready', heroId: h.id, moveId });
      return null;
    }

    case 'autoMiss': {
      if (!c) return 'not_in_combat';
      if (!selfOnly) return 'bad_target';
      if (c.shieldUp.includes(h.id)) return 'move_already_ready';
      c.shieldUp.push(h.id);
      spendMove(h, move, events);
      events.push({ type: 'shield_up', heroId: h.id });
      return null;
    }

    case 'reroll': {
      if (!selfOnly) return 'bad_target';
      const code = reroll(s, h, rng, events);
      if (code) return code;
      spendMove(h, move, events);
      return null;
    }

    case 'advantageOn': {
      if (!selfOnly) return 'bad_target';
      // Only the check it is for: a stat must match; sneak, locks and dodge are the DM's call.
      const stat = ['strong', 'quick', 'clever'].includes(e.on) ? (e.on as Stat) : null;
      const check = s.pendingChecks[h.id];
      if (check && stat && check.stat !== stat) return 'move_doesnt_fit';
      if (!check) return 'no_check_pending';
      const code = gainAdvantage(s, h, `move:${moveId}`, check, events);
      if (code) return code;
      spendMove(h, move, events);
      return null;
    }

    case 'petAssist': {
      // Animal Friend: no target gives advantage; a monster target takes a d6 from the pet.
      if (targetIds.length === 0) {
        const code = gainAdvantage(s, h, `move:${moveId}`, null, events);
        if (code) return code;
        spendMove(h, move, events);
        return null;
      }
      const list = monsters();
      if (typeof list === 'string') return list;
      if (list.length !== 1) return 'bad_target';
      spendMove(h, move, events);
      const m = list[0]!;
      hurtMonster(s, c!, m, m.copyOf ? 1 : rng(6), events);
      endTurn(s, events);
      return null;
    }

    case 'aoeDamage': {
      // Fireball: up to `targets` monsters, a d6 each.
      const list = monsters();
      if (typeof list === 'string') return list;
      if (list.length < 1 || list.length > e.targets) return 'bad_target';
      spendMove(h, move, events);
      for (const m of list) {
        if (m.status !== 'active') continue; // its maker fell first, or it ran when left alone
        hurtMonster(s, c!, m, m.copyOf ? 1 : rng(6), events);
      }
      endTurn(s, events);
      return null;
    }

    case 'rangedAttack': {
      // Sharp Shot, Magic Spark: this turn's attack roll, from far away with the move's stat.
      if (!c) return 'not_in_combat';
      if (targetIds.length !== 1) return 'bad_target';
      if (!c.attackRollId) return 'roll_first';
      spendMove(h, move, events); // a rejected attack discards the whole step
      return attack(s, h, targetIds[0]!, e.stat, c.attackRollId, rng, events);
    }

    case 'flavor': {
      // Little Magic and the like: the story effect is the DM's to tell.
      spendMove(h, move, events);
      return null;
    }
  }
}

// Advantage on the hero's pending check, or else on their attack roll this turn, before the roll.
function gainAdvantage(
  s: GameState,
  h: HeroState,
  source: string,
  check: PendingCheck | null,
  events: GameEvent[],
): RejectionCode | null {
  const pending = check ?? s.pendingChecks[h.id];
  const c = s.combat;
  if (pending) {
    if (pending.rollId) return 'roll_already_made';
    if (pending.advantage) return 'already_advantage';
    pending.advantage = true;
  } else if (c) {
    if (c.attackRollId) return 'roll_already_made';
    if (c.attackAdvantage) return 'already_advantage';
    c.attackAdvantage = true;
  } else return 'no_check_pending';
  events.push({ type: 'advantage_gained', heroId: h.id, source });
  return null;
}

// "Reroll any die": the hero's roll not yet used, or else their last failed check, rolled again and
// resolved anew. A failed check stays rerollable until the next story round (DECISIONS 34).
function reroll(s: GameState, h: HeroState, rng: Rng, events: GameEvent[]): RejectionCode | null {
  const c = s.combat;
  // A pending check owns the hero's live roll; only without one is it the attack roll.
  const pending = s.pendingChecks[h.id];
  const liveId = pending ? pending.rollId : c && c.order[c.turn] === h.id ? c.attackRollId : null;
  const live = liveId ? s.rolls[liveId] : undefined;
  if (liveId && live && !live.used) {
    live.dice = live.dice.map(() => rng(20));
    live.d20 = Math.max(...live.dice);
    events.push({ type: 'rerolled', heroId: h.id, rollId: liveId, ...diceOf(live) });
    return null;
  }
  const failed = s.lastFailed[h.id];
  if (!failed) return 'nothing_to_reroll';
  const dice = failed.advantage ? [rng(20), rng(20)] : [rng(20)];
  const rollId = `r${++s.seq}`;
  const d20 = Math.max(...dice);
  s.rolls[rollId] = { heroId: h.id, dice, d20, used: true };
  events.push({ type: 'rerolled', heroId: h.id, rollId, dice, d20 });
  const check = { ...failed, rollId };
  events.push(checkResult(h, check, d20));
  if (d20 + h.stats[check.stat] >= check.target) delete s.lastFailed[h.id];
  else s.lastFailed[h.id] = check;
  return null;
}

const diceOf = (r: { dice: number[]; d20: number }) => ({ dice: [...r.dice], d20: r.d20 });

/** The `check_resolved` event for a check and its d20: meet or beat the target. */
export function checkResult(h: HeroState, check: PendingCheck, d20: number): GameEvent {
  const total = d20 + h.stats[check.stat];
  return {
    type: 'check_resolved',
    checkId: check.checkId,
    heroId: h.id,
    stat: check.stat,
    rollId: check.rollId,
    d20,
    total,
    target: check.target,
    success: total >= check.target,
    natural: d20 === 20 ? 'amazing' : d20 === 1 ? 'silly' : null,
  };
}

/** Heals a hero from a potion, a move or a friendly NPC (DECISIONS 32). */
export function healHero(
  s: GameState,
  heroId: string,
  src: HealSource,
  rng: Rng,
  events: GameEvent[],
): RejectionCode | null {
  const { campaign } = s;
  const hero = (id: string) => s.heroes.find((x) => x.id === id);
  const h = hero(heroId);
  if (!h) return 'unknown_hero';
  if (h.hp >= h.hpMax) return 'already_full_hp';
  let amount: number;
  let label: string;
  if (src.kind === 'potion') {
    const owner = hero(src.fromHeroId ?? h.id);
    if (!owner) return 'unknown_hero';
    const at = owner.items.indexOf(src.itemId);
    if (at === -1) return 'item_not_owned';
    const item = campaign.items.find((i) => i.id === src.itemId);
    if (!item || item.kind !== 'potion' || item.effect.type !== 'heal')
      return 'not_a_healing_potion';
    amount = healAmount(item.effect.amount, h, rng);
    owner.items.splice(at, 1);
    events.push({ type: 'item_used', heroId: owner.id, itemId: src.itemId });
    label = `potion:${src.itemId}`;
  } else if (src.kind === 'move') {
    const owner = hero(src.heroId);
    if (!owner) return 'unknown_hero';
    if (owner.hp === 0) return 'hero_knocked_out';
    const move = owner.moves.find((m) => m.id === src.moveId);
    const spec = moveSpec(s, owner, src.moveId);
    if (!move || !spec) return 'unknown_move';
    if (spec.effect.type !== 'heal') return 'not_a_healing_move';
    if (move.usage !== 'any' && move.used >= move.max) return 'no_uses_left';
    amount = healAmount(spec.effect.amount, h, rng);
    spendMove(owner, move, events);
    label = `move:${src.moveId}`;
  } else {
    const npc = campaign.npcs.find((n) => n.id === src.npcId);
    if (!npc) return 'unknown_npc';
    if (!npc.friendly) return 'npc_not_friendly';
    // An NPC heals at most what a potion does: a d6 (DECISIONS 32).
    if (src.amount !== 'd6' && (!Number.isInteger(src.amount) || src.amount < 1))
      return 'bad_amount';
    if (src.amount !== 'd6' && src.amount > 6) return 'heal_too_big';
    amount = healAmount(src.amount, h, rng);
    label = `npc:${src.npcId}`;
  }
  gainHp(h, amount, label, events);
  return null;
}

function healAmount(amount: number | 'd6' | 'full', h: HeroState, rng: Rng): number {
  return amount === 'full' ? h.hpMax : amount === 'd6' ? rng(6) : amount;
}

/** Healing never goes past max HP; the event reports what was actually healed. */
export function gainHp(h: HeroState, amount: number, source: string, events: GameEvent[]) {
  const healed = Math.min(amount, h.hpMax - h.hp);
  h.hp += healed;
  events.push({ type: 'healed', heroId: h.id, amount: healed, hp: h.hp, source });
}
