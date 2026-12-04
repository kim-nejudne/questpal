// Combat: fights, turns, attacks and every monster mechanic (spec §7.5, §7.6; Handbook "Fights").
// apply() hands the combat commands here; decisions are in DECISIONS 33.
import type { Stat } from '@questpal/shared';
import type { GameEvent, RejectionCode } from './apply.js';
import type { Rng } from './rng.js';
import type {
  CombatState,
  GameState,
  HeroState,
  MonsterState,
  MonsterStatus,
  MoveState,
} from './state.js';

export type CombatOutcome = 'won' | 'fled' | 'surrendered' | 'befriended';

export type CombatCommand =
  | { type: 'start_combat'; encounterId: string }
  | { type: 'resolve_attack'; heroId: string; targetId: string; stat: Stat; rollId: string }
  | { type: 'monster_attack'; monsterId: string; targetHeroId: string }
  // monsterId is an instance ID; `reinforce` adds one more of its kind (the encounter's first kind if omitted).
  | { type: 'adjust_encounter'; lever: 'flee' | 'miss' | 'reinforce'; monsterId?: string }
  // SPEC-QUESTION: §7.5 has no tool for story triggers (grab the skull, offer cheese, bright light) (DECISIONS 33).
  | { type: 'trigger_mechanic'; monsterId: string; trigger?: 'light' | 'noise' }
  // Ends the active actor's turn without an attack; the API sends it after a hero's non-attack action.
  | { type: 'next_turn' }
  | { type: 'end_combat'; outcome: CombatOutcome };

export type CombatEvent =
  | {
      type: 'combat_started';
      encounterId: string;
      order: string[];
      monsters: { id: string; monsterId: string }[];
    }
  | { type: 'round_started'; round: number }
  | { type: 'turn_started'; round: number; actorId: string }
  | {
      type: 'attack_resolved';
      heroId: string;
      targetId: string;
      stat: Stat;
      rollId: string;
      d20: number;
      total: number;
      defense: number;
      hit: boolean;
      damage: number;
      natural: 'amazing' | 'silly' | null;
    }
  | { type: 'monster_hurt'; monsterId: string; amount: number; hp: number; condition: Condition }
  | { type: 'monster_out'; monsterId: string; status: Exclude<MonsterStatus, 'active'> }
  | { type: 'monster_rebuilt'; monsterId: string; hp: number }
  | { type: 'illusion_made'; monsterId: string; copyOf: string }
  | {
      type: 'monster_attacked';
      monsterId: string;
      heroId: string;
      kind: 'attack' | 'save'; // `save`: a hazardSave, rolled for the hero against the monster's target
      dice: number[];
      total: number;
      target: number;
      hit: boolean;
      damage: number;
      blockedBy: 'shield_up' | 'adjusted' | null;
    }
  | { type: 'encounter_adjusted'; lever: 'flee' | 'miss' | 'reinforce'; monsterId: string }
  | { type: 'combat_ended'; encounterId: string; outcome: CombatOutcome };

export type Condition = 'Fine' | 'Scratched' | 'Wobbly' | 'Ready to run';

/** A monster's health in words, so players never see its HP number (Binder: "The goblin looks wobbly!"). */
export function monsterCondition(hp: number, hpMax: number): Condition {
  const share = hp / hpMax;
  return share > 0.75
    ? 'Fine'
    : share > 0.5
      ? 'Scratched'
      : share > 0.25
        ? 'Wobbly'
        : 'Ready to run';
}

/** Hurts a hero: clamped at 0, knock-out, and all heroes down wakes everyone at 1 HP. */
export function hurtHero(
  s: GameState,
  h: HeroState,
  amount: number,
  source: string,
  events: GameEvent[],
) {
  h.hp = Math.max(0, h.hp - amount);
  events.push({ type: 'damaged', heroId: h.id, amount, hp: h.hp, source });
  if (h.hp > 0) return;
  delete s.pendingChecks[h.id];
  events.push({ type: 'knocked_out', heroId: h.id });
  if (s.heroes.every((x) => x.hp === 0)) {
    // Heroes never die: everyone wakes with 1 HP, rescued or captured (Binder; DECISIONS 32).
    for (const x of s.heroes) x.hp = 1;
    events.push({
      type: 'party_down',
      outcome: 'rescued_or_captured',
      heroIds: s.heroes.map((x) => x.id),
    });
  }
}

export function applyCombat(
  s: GameState,
  cmd: CombatCommand,
  rng: Rng,
  events: GameEvent[],
): RejectionCode | null {
  const { campaign } = s;
  const spec = (m: MonsterState) => campaign.monsters.find((x) => x.id === m.monsterId)!;
  const hero = (id: string) => s.heroes.find((h) => h.id === id);

  if (cmd.type === 'start_combat') {
    if (s.combat) return 'already_in_combat';
    const enc = campaign.encounters.find((e) => e.id === cmd.encounterId);
    if (!enc) return 'unknown_encounter';
    if (enc.chapterId !== s.chapterId) return 'encounter_not_here';
    const c: CombatState = {
      encounterId: enc.id,
      round: 0,
      order: s.heroes.map((h) => h.id),
      turn: -1,
      monsters: [],
      attackRollId: null,
      reinforced: false,
      shieldUp: [],
      attackAdvantage: false,
      boost: null,
    };
    // Scaling: count × party size ÷ 2, rounded up, minimum 1 (spec §7.6, E11).
    // SPEC-QUESTION: applied to bosses too, so 3–4 heroes meet two Grumbolds (DECISIONS 33).
    for (const group of enc.monsters) {
      const n = Math.max(1, Math.ceil((group.count * s.heroes.length) / 2));
      for (let i = 0; i < n; i++) c.order.push(addMonster(s, c, group.monsterId, null).id);
    }
    s.combat = c;
    events.push({
      type: 'combat_started',
      encounterId: enc.id,
      order: [...c.order],
      monsters: c.monsters.map((m) => ({ id: m.id, monsterId: m.monsterId })),
    });
    advance(s, c, events);
    return null;
  }

  const c = s.combat;
  if (!c) return 'not_in_combat';
  const monster = (id: string) => c.monsters.find((m) => m.id === id);

  switch (cmd.type) {
    case 'resolve_attack': {
      const h = hero(cmd.heroId);
      if (!h) return 'unknown_hero';
      return attack(s, h, cmd.targetId, cmd.stat, cmd.rollId, rng, events);
    }

    case 'monster_attack': {
      const m = monster(cmd.monsterId);
      if (!m) return 'unknown_monster';
      if (m.status !== 'active') return 'monster_not_fighting';
      if (c.order[c.turn] !== m.id) return 'not_your_turn'; // illusion copies never get a turn
      const h = hero(cmd.targetHeroId);
      if (!h) return 'unknown_hero';
      if (h.hp === 0) return 'hero_knocked_out';
      const ms = spec(m);
      const mech = ms.special.mechanic;
      let kind: 'attack' | 'save' = 'attack';
      let dice: number[];
      let total: number;
      let target: number;
      let damage: number;
      if (mech?.type === 'hazardSave') {
        // A breath or blast: the hero rolls to get out of the way instead of the monster rolling to hit.
        kind = 'save';
        dice = [rng(20)];
        total = dice[0]! + h.stats[mech.stat];
        target = mech.target;
        damage = total < target ? mech.damage : 0;
      } else {
        // Slow monsters: heroes dodge with advantage, so the monster keeps the lower of two d20s.
        dice = mech?.type === 'advantageToDodge' ? [rng(20), rng(20)] : [rng(20)];
        total = Math.min(...dice) + ms.hit;
        target = h.defense;
        damage = total >= target ? ms.damage : 0;
      }
      let blockedBy: 'shield_up' | 'adjusted' | null = null;
      if (damage && m.missNext) blockedBy = 'adjusted';
      else if (damage && kind === 'attack' && c.shieldUp.includes(h.id)) {
        // Shield Up!: one attack that would hit misses instead.
        c.shieldUp = c.shieldUp.filter((id) => id !== h.id);
        blockedBy = 'shield_up';
      }
      if (blockedBy) damage = 0;
      m.missNext = false;
      const hit = damage > 0;
      events.push({
        type: 'monster_attacked',
        monsterId: m.id,
        heroId: h.id,
        kind,
        dice,
        total,
        target,
        hit,
        damage,
        blockedBy,
      });
      if (hit) hurtHero(s, h, damage, `monster:${m.id}`, events);
      advance(s, c, events);
      return null;
    }

    case 'adjust_encounter': {
      if (cmd.lever === 'reinforce') {
        if (c.reinforced) return 'already_reinforced';
        const enc = campaign.encounters.find((e) => e.id === c.encounterId)!;
        // Binder: "If it's too easy, add one more goblin or bat"; never a second boss.
        if (enc.difficulty === 'boss') return 'no_reinforce_in_boss';
        let kind = enc.monsters[0]!.monsterId;
        if (cmd.monsterId) {
          const m = monster(cmd.monsterId);
          if (!m || m.copyOf) return 'unknown_monster';
          kind = m.monsterId;
        }
        const added = addMonster(s, c, kind, null);
        c.order.push(added.id);
        c.reinforced = true;
        events.push({ type: 'encounter_adjusted', lever: 'reinforce', monsterId: added.id });
        return null;
      }
      if (!cmd.monsterId) return 'monster_needed';
      const m = monster(cmd.monsterId);
      if (!m) return 'unknown_monster';
      if (m.status !== 'active') return 'monster_not_fighting';
      events.push({ type: 'encounter_adjusted', lever: cmd.lever, monsterId: m.id });
      if (cmd.lever === 'miss') m.missNext = true;
      else leave(s, c, m, 'fled', events);
      moveOnIfGone(s, events);
      return null;
    }

    case 'trigger_mechanic': {
      const m = monster(cmd.monsterId);
      if (!m) return 'unknown_monster';
      const mech = spec(m).special.mechanic;
      if (mech?.type === 'rebuild') {
        // Its skull is grabbed: it stays in pieces.
        if (m.status !== 'fallen') return 'monster_not_fighting';
        m.status = 'defeated';
        m.rebuildIn = null;
        events.push({ type: 'monster_out', monsterId: m.id, status: 'defeated' });
        return null;
      }
      if (m.status !== 'active') return 'monster_not_fighting';
      if (mech?.type === 'pacifiedBy') {
        leave(s, c, m, 'pacified', events);
        moveOnIfGone(s, events);
        return null;
      }
      if (mech?.type === 'fleeFrom' && cmd.trigger === mech.trigger) {
        // Light or noise scares the whole flock of that kind, not one bat.
        for (const x of c.monsters)
          if (x.monsterId === m.monsterId && x.status === 'active' && !x.copyOf)
            leave(s, c, x, 'fled', events);
        moveOnIfGone(s, events);
        return null;
      }
      return 'no_such_mechanic';
    }

    case 'next_turn':
      advance(s, c, events);
      return null;

    case 'end_combat': {
      // `won` means beaten: an invulnerable monster left standing calls for another outcome (DECISIONS 33).
      if (cmd.outcome === 'won' && c.monsters.some((m) => m.status === 'active' && !m.copyOf))
        return 'monsters_still_fighting';
      for (const h of s.heroes) for (const mv of h.moves) if (mv.usage === 'per-fight') mv.used = 0;
      s.combat = null;
      pruneRolls(s);
      events.push({ type: 'combat_ended', encounterId: c.encounterId, outcome: cmd.outcome });
      return null;
    }
  }
}

/**
 * The active hero's attack with this turn's roll: d20 + stat ≥ Defense hits for one d6 plus the
 * best weapon bonus and any armed damage move. It ends the hero's turn. Shared by resolve_attack and
 * ranged moves (Sharp Shot, Magic Spark).
 */
export function attack(
  s: GameState,
  h: HeroState,
  targetId: string,
  stat: Stat,
  rollId: string,
  rng: Rng,
  events: GameEvent[],
): RejectionCode | null {
  const c = s.combat;
  if (!c) return 'not_in_combat';
  if (h.hp === 0) return 'hero_knocked_out';
  if (c.order[c.turn] !== h.id) return 'not_your_turn';
  const roll = s.rolls[rollId];
  if (!roll) return 'unknown_roll';
  if (roll.heroId !== h.id) return 'not_your_roll';
  if (roll.used) return 'roll_already_used';
  if (c.attackRollId !== rollId) return 'not_this_check'; // a check's roll, or another turn's
  const target = c.monsters.find((m) => m.id === targetId);
  if (!target) return 'unknown_monster';
  if (target.status !== 'active') return 'monster_not_fighting';
  const ms = s.campaign.monsters.find((x) => x.id === target.monsterId)!;
  if (ms.behavior.invulnerable) return 'cant_be_hurt'; // the roll stays unused
  roll.used = true;
  // An illusion copy shares its maker's monsterId, so it has the same Defense.
  const defense = ms.defense;
  const total = roll.d20 + h.stats[stat];
  const hit = total >= defense; // meet or beat, like checks (DECISIONS 33)
  const boost = c.boost;
  // Damage: one d6 (plus a boost's extra dice) and bonuses; an illusion pops on any hit.
  let damage = 0;
  if (hit && target.copyOf) damage = 1;
  else if (hit) {
    damage = weaponBonus(s, h) + (boost?.bonus ?? 0);
    for (let i = 0; i <= (boost?.dice ?? 0); i++) damage += rng(6);
  }
  events.push({
    type: 'attack_resolved',
    heroId: h.id,
    targetId: target.id,
    stat,
    rollId,
    d20: roll.d20,
    total,
    defense,
    hit,
    damage,
    natural: roll.d20 === 20 ? 'amazing' : roll.d20 === 1 ? 'silly' : null,
  });
  // "When you hit": a miss keeps the armed move's use (DECISIONS 34).
  if (hit && boost)
    spendMove(
      h,
      h.moves.find((m) => m.id === boost.moveId)!,
      events,
    );
  if (hit) hurtMonster(s, c, target, damage, events);
  advance(s, c, events);
  return null;
}

/** Spends one use of a limited move and reports what is left. */
export function spendMove(h: HeroState, move: MoveState, events: GameEvent[]) {
  if (move.usage !== 'any') move.used++;
  events.push({
    type: 'move_used',
    heroId: h.id,
    moveId: move.id,
    usesLeft: move.usage === 'any' ? null : move.max - move.used,
  });
}

/** Ends the active actor's turn, if a fight is on. */
export function endTurn(s: GameState, events: GameEvent[]) {
  if (s.combat) advance(s, s.combat, events);
}

function addMonster(s: GameState, c: CombatState, monsterId: string, copyOf: string | null) {
  const ms = s.campaign.monsters.find((x) => x.id === monsterId);
  if (!ms) throw new Error(`campaign has no monster ${monsterId}`); // validateCampaign rules this out
  const n = c.monsters.filter((m) => m.monsterId === monsterId).length + 1;
  const hp = copyOf ? 1 : ms.hp; // illusion copies have 1 HP (copyHp is the literal 1)
  const m: MonsterState = {
    id: `${monsterId}-${n}`,
    monsterId,
    hp,
    hpMax: hp,
    status: 'active',
    copyOf,
    rebuildIn: null,
    missNext: false,
  };
  c.monsters.push(m);
  return m;
}

export function hurtMonster(
  s: GameState,
  c: CombatState,
  m: MonsterState,
  amount: number,
  events: GameEvent[],
) {
  m.hp = Math.max(0, m.hp - amount);
  const cond = monsterCondition(m.hp, m.hpMax);
  events.push({ type: 'monster_hurt', monsterId: m.id, amount, hp: m.hp, condition: cond });
  const ms = s.campaign.monsters.find((x) => x.id === m.monsterId)!;
  const b = ms.behavior;
  if (m.hp === 0) {
    const mech = ms.special.mechanic;
    if (mech?.type === 'rebuild' && !m.copyOf) {
      m.rebuildIn = mech.turns;
      leave(s, c, m, 'fallen', events);
    } else leave(s, c, m, 'defeated', events);
  } else if (m.copyOf) return;
  else if (b.surrendersAtHp !== undefined && m.hp <= b.surrendersAtHp)
    leave(s, c, m, 'surrendered', events);
  else if (b.fleesAtHp !== undefined && m.hp <= b.fleesAtHp) leave(s, c, m, 'fled', events);
}

// A monster leaves the fight. Its illusion copies vanish with it, and a lone `fleeWhenLast` monster runs.
function leave(
  s: GameState,
  c: CombatState,
  m: MonsterState,
  status: Exclude<MonsterStatus, 'active'>,
  events: GameEvent[],
) {
  m.status = status;
  events.push({ type: 'monster_out', monsterId: m.id, status });
  for (const copy of c.monsters)
    if (copy.copyOf === m.id && copy.status === 'active') {
      copy.status = 'defeated';
      events.push({ type: 'monster_out', monsterId: copy.id, status: 'defeated' });
    }
  if (m.copyOf) return;
  const left = c.monsters.filter((x) => x.status === 'active' && !x.copyOf);
  const last = left[0];
  const mech = last && s.campaign.monsters.find((x) => x.id === last.monsterId)!.special.mechanic;
  // Only on a departure: a goblin that starts alone stays to fight ("when it's the last one left").
  if (left.length === 1 && mech?.type === 'fleeWhenLast') leave(s, c, last!, 'fled', events);
}

/** If the actor whose turn it is can no longer act (fled, pacified, knocked out), the next one goes. */
export function moveOnIfGone(s: GameState, events: GameEvent[]) {
  const c = s.combat;
  if (!c) return;
  const id = c.order[c.turn];
  const h = s.heroes.find((x) => x.id === id);
  const up = h ? h.hp > 0 : c.monsters.find((m) => m.id === id)?.status === 'active';
  if (!up) advance(s, c, events);
}

// Moves to the next hero who is awake or monster still fighting; past the end, a new round starts.
function advance(s: GameState, c: CombatState, events: GameEvent[]) {
  c.attackRollId = null;
  c.attackAdvantage = false;
  c.boost = null;
  for (let step = 0; step <= 2 * c.order.length; step++) {
    c.turn++;
    if (c.turn >= c.order.length || c.round === 0) {
      c.turn = 0;
      startRound(s, c, events);
    }
    const id = c.order[c.turn]!;
    const h = s.heroes.find((x) => x.id === id);
    const up = h ? h.hp > 0 : c.monsters.find((m) => m.id === id)?.status === 'active';
    if (up) {
      events.push({ type: 'turn_started', round: c.round, actorId: id });
      return;
    }
  }
  throw new Error('no one can act'); // unreachable: all heroes down wakes the party
}

function startRound(s: GameState, c: CombatState, events: GameEvent[]) {
  c.round++;
  pruneRolls(s);
  events.push({ type: 'round_started', round: c.round });
  for (const m of [...c.monsters]) {
    const mech = s.campaign.monsters.find((x) => x.id === m.monsterId)!.special.mechanic;
    if (m.status === 'fallen' && m.rebuildIn !== null && --m.rebuildIn === 0) {
      m.status = 'active';
      m.hp = m.hpMax;
      m.rebuildIn = null;
      events.push({ type: 'monster_rebuilt', monsterId: m.id, hp: m.hp });
    }
    // Once per round the illusionist makes a 1-HP copy of itself.
    if (mech?.type === 'illusionCopy' && m.status === 'active' && !m.copyOf) {
      const copy = addMonster(s, c, m.monsterId, m.id);
      events.push({ type: 'illusion_made', monsterId: copy.id, copyOf: m.id });
    }
  }
}

// Rolls only live for their round; a pending check keeps its own roll.
function pruneRolls(s: GameState) {
  const keep = new Set(Object.values(s.pendingChecks).map((p) => p.rollId));
  for (const id of Object.keys(s.rolls)) if (!keep.has(id)) delete s.rolls[id];
}

// The best `damageBonus` among the hero's items: a hero swings one weapon at a time.
function weaponBonus(s: GameState, h: HeroState): number {
  let best = 0;
  for (const id of h.items) {
    const e = s.campaign.items.find((i) => i.id === id)?.effect;
    if (e?.type === 'damageBonus') best = Math.max(best, e.amount);
  }
  return best;
}
