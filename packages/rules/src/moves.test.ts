// Moves and device actions: every TypedEffect through use_move, use limits, Shield Up!, Hero Tokens
// and potions, on Dragonfall Keep's heroes and the Handbook's numbers (spec §7.5, §7.6; DECISIONS 34).
import type { Campaign, TypedEffect } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { apply, type ApplyResult, type Command, type GameEvent } from './apply.js';
import { keep, twoHeroes } from './dragonfall.fixture.js';
import { fixedRng, type Rng } from './rng.js';
import { newGame, type GameState } from './state.js';

const noDice: Rng = () => {
  throw new Error('no die should be rolled');
};
function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if ('rejected' in r) throw new Error(`rejected: ${r.rejected}`);
  return r;
}
const step = (s: GameState, c: Command, rng: Rng = noDice) => ok(apply(s, c, rng));
const rejected = (s: GameState, c: Command, rng: Rng = noDice) =>
  (apply(s, c, rng) as { rejected?: string }).rejected;

const ALL = [
  { id: 'pip', name: 'Sir Pip', archetype: 'protector' },
  { id: 'mira', name: 'Mira', archetype: 'brain' },
  { id: 'wren', name: 'Wren', archetype: 'sharpshooter' },
  { id: 'bram', name: 'Bramble', archetype: 'trickster' },
] as const;
const party = (ids: string[], campaign: Campaign = keep) =>
  newGame(campaign, {
    ageGroup: '9-10',
    heroes: ALL.filter((h) => ids.includes(h.id)).map((h) => ({ ...h })),
  });

/** Dragonfall Keep with Mira's Little Magic swapped for another effect, to test effects no class has. */
const withLittleMagic = (effect: TypedEffect, usage: 'any' | 'per-rest' = 'per-rest') => {
  const campaign = structuredClone(keep);
  const brain = campaign.archetypes.find((a) => a.archetype === 'brain')!;
  brain.moves = brain.moves.map((m) => (m.id === 'little-magic' ? { ...m, effect, usage } : m));
  return campaign;
};

const goblins = (s = twoHeroes()) =>
  step(s, { type: 'start_combat', encounterId: 'e-pie-goblins' });
const toTurn = (s: GameState, actorId: string) => {
  for (let i = 0; i < 20 && s.combat!.order[s.combat!.turn] !== actorId; i++)
    s = step(s, { type: 'next_turn' }).state;
  return s;
};
const use = (heroId: string, moveId: string, targetIds: string[] = []): Command => ({
  type: 'use_move',
  heroId,
  moveId,
  targetIds,
});
const hero = (s: GameState, id: string) => s.heroes.find((h) => h.id === id)!;
const move = (s: GameState, heroId: string, moveId: string) =>
  hero(s, heroId).moves.find((m) => m.id === moveId)!;
const mon = (s: GameState, id: string) => s.combat!.monsters.find((m) => m.id === id)!;
const active = (s: GameState) => s.combat!.order[s.combat!.turn];
const attackRoll = (s: GameState, heroId: string, ...d20: number[]) =>
  step(s, { type: 'roll', heroId }, fixedRng(...d20)).state;

describe('use_move: who may use what', () => {
  it('rejects an unknown hero, a move the hero does not own, and a knocked-out hero', () => {
    const s = twoHeroes();
    expect(rejected(s, use('nobody', 'fireball'))).toBe('unknown_hero');
    expect(rejected(s, use('pip', 'fireball'))).toBe('unknown_move');
    s.heroes[0]!.hp = 0;
    expect(rejected(s, use('pip', 'shield-up'))).toBe('hero_knocked_out');
  });

  it('in a fight, only the hero whose turn it is can use a move', () => {
    const s = goblins().state; // Sir Pip's turn
    expect(rejected(s, use('mira', 'fireball', ['goblin-1']))).toBe('not_your_turn');
  });

  it('counts per-rest uses: Fireball once, back only after a long rest, not after a fight', () => {
    let s = toTurn(goblins().state, 'mira');
    s = step(s, use('mira', 'fireball', ['goblin-1']), fixedRng(1)).state;
    s = toTurn(s, 'mira');
    expect(rejected(s, use('mira', 'fireball', ['goblin-1']))).toBe('no_uses_left');
    s = step(s, { type: 'end_combat', outcome: 'fled' }).state;
    expect(move(s, 'mira', 'fireball').used).toBe(1);
    s = step(s, { type: 'rest', kind: 'long' }).state;
    expect(move(s, 'mira', 'fireball').used).toBe(0);
  });

  it('counts per-fight uses: Shield Up! comes back when the fight ends', () => {
    let s = step(goblins().state, use('pip', 'shield-up')).state;
    expect(move(s, 'pip', 'shield-up').used).toBe(1);
    s = step(s, { type: 'next_turn' }).state;
    s = toTurn(s, 'pip');
    expect(rejected(s, use('pip', 'shield-up'))).toBe('no_uses_left');
    s = step(s, { type: 'end_combat', outcome: 'fled' }).state;
    expect(move(s, 'pip', 'shield-up').used).toBe(0);
  });

  it('never runs out of an `any` move: Magic Spark again and again', () => {
    let s = toTurn(goblins().state, 'mira');
    for (let round = 0; round < 3; round++) {
      s = attackRoll(s, 'mira', 2); // 2 + 3 Clever = 5, a miss: no damage die
      const r = step(s, use('mira', 'magic-spark', ['goblin-1']));
      expect(r.events).toContainEqual({
        type: 'move_used',
        heroId: 'mira',
        moveId: 'magic-spark',
        usesLeft: null,
      });
      s = toTurn(r.state, 'mira');
    }
  });
});

describe('use_move: each TypedEffect', () => {
  it('extraDamageDice (Mighty Swing): two d6 on a hit, and the use is spent', () => {
    let s = step(goblins().state, use('pip', 'mighty-swing', ['goblin-1'])).state;
    expect(s.combat!.boost).toEqual({ moveId: 'mighty-swing', dice: 1, bonus: 0 });
    expect(rejected(s, use('pip', 'mighty-swing'))).toBe('move_already_ready');
    s = attackRoll(s, 'pip', 12); // 12 + 3 Strong = 15 ≥ goblin Defense 10
    const rollId = s.combat!.attackRollId!;
    const r = step(
      s,
      { type: 'resolve_attack', heroId: 'pip', targetId: 'goblin-1', stat: 'strong', rollId },
      fixedRng(1, 2),
    );
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'attack_resolved', damage: 3 }),
    );
    expect(move(r.state, 'pip', 'mighty-swing').used).toBe(1);
    expect(r.state.combat!.boost).toBeNull();
  });

  it('extraDamageDice: a miss keeps the use ("when you hit")', () => {
    let s = step(goblins().state, use('pip', 'mighty-swing')).state;
    s = attackRoll(s, 'pip', 3); // 3 + 3 = 6 < 10
    const rollId = s.combat!.attackRollId!;
    const r = step(s, {
      type: 'resolve_attack',
      heroId: 'pip',
      targetId: 'goblin-1',
      stat: 'strong',
      rollId,
    });
    expect(move(r.state, 'pip', 'mighty-swing').used).toBe(0);
    expect(r.state.combat!.boost).toBeNull();
  });

  it('extraDamageDice with `unseen` (Surprise Strike) arms the same way', () => {
    const s = toTurn(goblins(party(['pip', 'bram'])).state, 'bram');
    const r = step(s, use('bram', 'surprise-strike'));
    expect(r.state.combat!.boost).toEqual({ moveId: 'surprise-strike', dice: 1, bonus: 0 });
    expect(rejected(party(['bram']), use('bram', 'surprise-strike'))).toBe('not_in_combat');
  });

  it('damageBonus: adds its amount to this turn’s hit', () => {
    let s = toTurn(
      goblins(party(['pip', 'mira'], withLittleMagic({ type: 'damageBonus', amount: 2 }))).state,
      'mira',
    );
    s = step(s, use('mira', 'little-magic')).state;
    s = attackRoll(s, 'mira', 10);
    const r = step(s, use('mira', 'magic-spark', ['goblin-2']), fixedRng(1));
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'attack_resolved', damage: 3 }),
    );
    expect(mon(r.state, 'goblin-2').hp).toBe(1);
  });

  it('autoMiss (Shield Up!): arms the shield and blocks the next hit', () => {
    let s = step(goblins().state, use('pip', 'shield-up')).state;
    expect(s.combat!.shieldUp).toEqual(['pip']);
    s = toTurn(step(s, { type: 'next_turn' }).state, 'goblin-1');
    const r = step(
      s,
      { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'pip' },
      fixedRng(20),
    );
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'monster_attacked', blockedBy: 'shield_up', damage: 0 }),
    );
    expect(rejected(twoHeroes(), use('pip', 'shield-up'))).toBe('not_in_combat');
    expect(rejected(goblins().state, use('pip', 'shield-up', ['mira']))).toBe('bad_target');
  });

  it('reroll: rolls the hero’s unused roll again', () => {
    let s = party(['pip', 'mira'], withLittleMagic({ type: 'reroll', per: 'rest' }));
    expect(rejected(s, use('mira', 'little-magic'))).toBe('nothing_to_reroll');
    s = step(s, {
      type: 'request_check',
      heroIds: ['mira'],
      stat: 'clever',
      difficulty: 'hard',
      reason: 'riddle',
    }).state;
    s = step(s, { type: 'roll', heroId: 'mira' }, fixedRng(3)).state;
    const rollId = s.pendingChecks.mira!.rollId!;
    const r = step(s, use('mira', 'little-magic'), fixedRng(18));
    expect(r.events).toContainEqual({
      type: 'rerolled',
      heroId: 'mira',
      rollId,
      dice: [18],
      d20: 18,
    });
    expect(move(r.state, 'mira', 'little-magic').used).toBe(1);
    const done = step(r.state, { type: 'resolve_check', heroId: 'mira', rollId });
    expect(done.events[0]).toMatchObject({ d20: 18, total: 21, success: true });
  });

  it('advantageOn (Sneaky): advantage on the pending check before the roll', () => {
    let s = party(['bram']);
    expect(rejected(s, use('bram', 'sneaky'))).toBe('no_check_pending');
    s = step(s, {
      type: 'request_check',
      heroIds: ['bram'],
      stat: 'quick',
      difficulty: 'hard',
      reason: 'sneak',
    }).state;
    s = step(s, use('bram', 'sneaky')).state;
    expect(s.pendingChecks.bram!.advantage).toBe(true);
    expect(rejected(s, use('bram', 'sneaky'))).toBe('already_advantage');
    const r = step(s, { type: 'roll', heroId: 'bram' }, fixedRng(4, 17));
    expect(r.events[0]).toMatchObject({ dice: [4, 17], d20: 17 });
    expect(rejected(r.state, use('bram', 'sneaky'))).toBe('roll_already_made');
  });

  it('advantageOn a stat only helps checks of that stat', () => {
    let s = party(['mira'], withLittleMagic({ type: 'advantageOn', on: 'clever' }, 'any'));
    s = step(s, {
      type: 'request_check',
      heroIds: ['mira'],
      stat: 'strong',
      difficulty: 'normal',
      reason: 'lift',
    }).state;
    expect(rejected(s, use('mira', 'little-magic'))).toBe('move_doesnt_fit');
  });

  it('petAssist (Animal Friend) with no target: advantage on this turn’s attack roll', () => {
    let s = toTurn(goblins(party(['pip', 'wren'])).state, 'wren');
    s = step(s, use('wren', 'animal-friend')).state;
    expect(s.combat!.attackAdvantage).toBe(true);
    const r = step(s, { type: 'roll', heroId: 'wren' }, fixedRng(5, 16));
    expect(r.events[0]).toMatchObject({ dice: [5, 16], d20: 16 });
    expect(move(r.state, 'wren', 'animal-friend').used).toBe(1);
  });

  it('petAssist with a monster target: the pet bites for a d6 and the turn ends', () => {
    const s = toTurn(goblins(party(['pip', 'wren'])).state, 'wren');
    const r = step(s, use('wren', 'animal-friend', ['goblin-2']), fixedRng(3));
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'monster_hurt', monsterId: 'goblin-2', amount: 3, hp: 1 }),
    );
    expect(active(r.state)).not.toBe('wren');
    expect(move(r.state, 'wren', 'animal-friend').used).toBe(1);
  });

  it('aoeDamage (Fireball): a d6 to up to 3 monsters; a goblin left alone runs', () => {
    const s = toTurn(goblins().state, 'mira');
    expect(rejected(s, use('mira', 'fireball'))).toBe('bad_target');
    expect(rejected(s, use('mira', 'fireball', ['goblin-1', 'goblin-1']))).toBe('bad_target');
    expect(rejected(s, use('mira', 'fireball', ['goblin-9']))).toBe('unknown_monster');
    // goblin-1 and goblin-2 fall; goblin-3 is the last and flees before its die is rolled.
    const r = step(
      s,
      use('mira', 'fireball', ['goblin-1', 'goblin-2', 'goblin-3']),
      fixedRng(4, 6),
    );
    expect(['goblin-1', 'goblin-2', 'goblin-3'].map((id) => mon(r.state, id).status)).toEqual([
      'defeated',
      'defeated',
      'fled',
    ]);
    expect(move(r.state, 'mira', 'fireball').used).toBe(1);
  });

  it('aoeDamage allows no more targets than the effect says and never an invulnerable one', () => {
    const four = party(['pip', 'mira', 'wren', 'bram']);
    const s = toTurn(goblins(four).state, 'mira'); // 6 goblins for 4 heroes
    expect(
      rejected(s, use('mira', 'fireball', ['goblin-1', 'goblin-2', 'goblin-3', 'goblin-4'])),
    ).toBe('bad_target');
    const tower = twoHeroes();
    tower.chapterId = 'ch5';
    let t = step(tower, { type: 'start_combat', encounterId: 'e-tower-top' }).state;
    t = toTurn(t, 'mira');
    expect(rejected(t, use('mira', 'fireball', ['ember-1']))).toBe('cant_be_hurt');
  });

  it('rangedAttack (Magic Spark, Sharp Shot): this turn’s roll with the move’s stat', () => {
    let s = toTurn(goblins().state, 'mira');
    expect(rejected(s, use('mira', 'magic-spark', ['goblin-1']))).toBe('roll_first');
    s = attackRoll(s, 'mira', 7); // 7 + 3 Clever = 10, meets Defense 10
    expect(rejected(s, use('mira', 'magic-spark', []))).toBe('bad_target');
    const r = step(s, use('mira', 'magic-spark', ['goblin-1']), fixedRng(4));
    expect(r.events).toContainEqual(
      expect.objectContaining({
        type: 'attack_resolved',
        stat: 'clever',
        total: 10,
        hit: true,
        damage: 4,
      }),
    );
    expect(mon(r.state, 'goblin-1').status).toBe('defeated');

    let w = toTurn(goblins(party(['pip', 'wren'])).state, 'wren');
    w = attackRoll(w, 'wren', 7); // 7 + 3 Quick = 10
    const shot = step(w, use('wren', 'sharp-shot', ['goblin-1']), fixedRng(2));
    expect(shot.events).toContainEqual(
      expect.objectContaining({ type: 'attack_resolved', stat: 'quick', hit: true, damage: 2 }),
    );
  });

  it('heal: a healing move heals its one target and spends a use', () => {
    let s = party(['pip', 'mira'], withLittleMagic({ type: 'heal', amount: 'd6' }));
    expect(rejected(s, use('mira', 'little-magic', ['pip']))).toBe('already_full_hp');
    hero(s, 'pip').hp = 4;
    expect(rejected(s, use('mira', 'little-magic', []))).toBe('bad_target');
    const r = step(s, use('mira', 'little-magic', ['pip']), fixedRng(5));
    expect(hero(r.state, 'pip').hp).toBe(9);
    expect(move(r.state, 'mira', 'little-magic').used).toBe(1);
    s = r.state;
    hero(s, 'pip').hp = 4;
    expect(rejected(s, use('mira', 'little-magic', ['pip']))).toBe('no_uses_left');
  });

  it('flavor (Little Magic): only reported; the story effect is the DM’s', () => {
    const s = twoHeroes();
    const r = step(s, use('mira', 'little-magic'));
    expect(r.events).toEqual([
      { type: 'move_used', heroId: 'mira', moveId: 'little-magic', usesLeft: null },
    ]);
    expect(r.state.heroes).toEqual(s.heroes);
  });
});

describe('arm_shield_up', () => {
  it('arms Shield Up! on the hero’s own turn and spends its use', () => {
    const s = goblins().state;
    const r = step(s, { type: 'arm_shield_up', heroId: 'pip' });
    expect(r.state.combat!.shieldUp).toEqual(['pip']);
    expect(r.events).toContainEqual({ type: 'shield_up', heroId: 'pip' });
    expect(active(r.state)).toBe('pip'); // it doesn't use up the turn
    expect(rejected(s, { type: 'arm_shield_up', heroId: 'mira' })).toBe('not_your_turn');
    expect(rejected(toTurn(s, 'mira'), { type: 'arm_shield_up', heroId: 'mira' })).toBe(
      'unknown_move',
    );
  });
});

describe('spend_token', () => {
  const withToken = (s: GameState, heroId: string) =>
    step(s, { type: 'award_token', heroId, reason: 'brave' }).state;

  it('needs a token', () => {
    expect(rejected(twoHeroes(), { type: 'spend_token', heroId: 'pip', use: 'advantage' })).toBe(
      'no_tokens',
    );
  });

  it('advantage: on the pending check, before the roll', () => {
    let s = withToken(twoHeroes(), 'pip');
    expect(rejected(s, { type: 'spend_token', heroId: 'pip', use: 'advantage' })).toBe(
      'no_check_pending',
    );
    s = step(s, {
      type: 'request_check',
      heroIds: ['pip'],
      stat: 'strong',
      difficulty: 'hard',
      reason: 'door',
    }).state;
    const r = step(s, { type: 'spend_token', heroId: 'pip', use: 'advantage' });
    expect(r.state.pendingChecks.pip!.advantage).toBe(true);
    expect(hero(r.state, 'pip').tokens).toBe(0);
    expect(r.events).toContainEqual({
      type: 'token_spent',
      heroId: 'pip',
      use: 'advantage',
      tokens: 0,
    });
  });

  it('advantage: a rejected spend keeps the token', () => {
    let s = withToken(twoHeroes(), 'pip');
    s = step(s, {
      type: 'request_check',
      heroIds: ['pip'],
      stat: 'strong',
      difficulty: 'hard',
      reason: 'door',
      advantage: true,
    }).state;
    expect(rejected(s, { type: 'spend_token', heroId: 'pip', use: 'advantage' })).toBe(
      'already_advantage',
    );
  });

  it('reroll: a failed check is rolled again and resolved anew', () => {
    let s = withToken(twoHeroes(), 'pip');
    s = step(s, {
      type: 'request_check',
      heroIds: ['pip'],
      stat: 'strong',
      difficulty: 'hard',
      reason: 'door',
    }).state;
    s = step(s, { type: 'roll', heroId: 'pip' }, fixedRng(2)).state;
    const rollId = s.pendingChecks.pip!.rollId!;
    const failed = step(s, { type: 'resolve_check', heroId: 'pip', rollId });
    expect(failed.events[0]).toMatchObject({ success: false, total: 5 });
    const r = step(
      failed.state,
      { type: 'spend_token', heroId: 'pip', use: 'reroll' },
      fixedRng(14),
    );
    expect(r.events).toContainEqual(
      expect.objectContaining({
        type: 'check_resolved',
        heroId: 'pip',
        d20: 14,
        total: 17,
        target: 15,
        success: true,
      }),
    );
    expect(hero(r.state, 'pip').tokens).toBe(0);
    expect(r.state.lastFailed).toEqual({});
  });

  it('reroll: the chance ends with the next round or a new check', () => {
    let s = withToken(withToken(twoHeroes(), 'pip'), 'mira');
    s = step(s, {
      type: 'request_check',
      heroIds: ['pip', 'mira'],
      stat: 'strong',
      difficulty: 'hard',
      reason: 'door',
    }).state;
    for (const id of ['pip', 'mira']) {
      s = step(s, { type: 'roll', heroId: id }, fixedRng(1)).state;
      s = step(s, {
        type: 'resolve_check',
        heroId: id,
        rollId: s.pendingChecks[id]!.rollId!,
      }).state;
    }
    const again = step(s, {
      type: 'request_check',
      heroIds: ['pip'],
      stat: 'quick',
      difficulty: 'normal',
      reason: 'jump',
    }).state;
    expect(again.lastFailed.pip).toBeUndefined();
    const next = step(s, { type: 'begin_round' }).state;
    expect(rejected(next, { type: 'spend_token', heroId: 'mira', use: 'reroll' })).toBe(
      'nothing_to_reroll',
    );
  });

  it('reroll: an attack roll not yet used is rolled again', () => {
    let s = goblins(withToken(twoHeroes(), 'pip')).state;
    s = attackRoll(s, 'pip', 2);
    const rollId = s.combat!.attackRollId!;
    const r = step(s, { type: 'spend_token', heroId: 'pip', use: 'reroll' }, fixedRng(19));
    expect(r.state.rolls[rollId]).toMatchObject({ dice: [19], d20: 19, used: false });
    expect(r.state.combat!.attackRollId).toBe(rollId);
  });
});

describe('drink_potion', () => {
  it('heals the Handbook potion’s 6 HP and uses it up', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'drink_potion', heroId: 'pip' })).toBe('already_full_hp');
    hero(s, 'pip').hp = 3;
    const r = step(s, { type: 'drink_potion', heroId: 'pip' });
    expect(hero(r.state, 'pip').hp).toBe(9);
    expect(hero(r.state, 'pip').items).not.toContain('potion');
    hero(r.state, 'pip').hp = 3;
    expect(rejected(r.state, { type: 'drink_potion', heroId: 'pip' })).toBe('no_potion');
  });

  it('in a fight, only on the hero’s own turn, and it is their one thing', () => {
    const s = goblins().state;
    hero(s, 'mira').hp = 2;
    hero(s, 'pip').hp = 2;
    expect(rejected(s, { type: 'drink_potion', heroId: 'mira' })).toBe('not_your_turn');
    const r = step(s, { type: 'drink_potion', heroId: 'pip' });
    expect(hero(r.state, 'pip').hp).toBe(8);
    expect(active(r.state)).toBe('mira');
  });
});
