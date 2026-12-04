// Combat: start, turns, attacks, monster attacks, levers and every monster mechanic, on Dragonfall
// Keep's numbers (spec §7.5, §7.6; Handbook "Fights"; Binder monster table).
import { describe, expect, it } from 'vitest';
import { apply, type ApplyResult, type Command, type GameEvent } from './apply.js';
import { monsterCondition } from './combat.js';
import { keep, twoHeroes } from './dragonfall.fixture.js';
import { fixedRng, seededRng, type Rng } from './rng.js';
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
const party = (n: number, campaign = keep) =>
  newGame(campaign, { ageGroup: '9-10', heroes: ALL.slice(0, n).map((h) => ({ ...h })) });

/** Moves the party to the encounter's chapter and starts the fight. */
function fight(encounterId: string, state = twoHeroes()) {
  state.chapterId = keep.encounters.find((e) => e.id === encounterId)!.chapterId;
  return step(state, { type: 'start_combat', encounterId });
}

/** The active hero rolls `d20` and attacks; `dice` are the damage rolls. */
function attack(s: GameState, heroId: string, targetId: string, d20: number, ...dice: number[]) {
  const rolled = step(s, { type: 'roll', heroId }, fixedRng(d20));
  const rollId = rolled.state.combat!.attackRollId!;
  return step(
    rolled.state,
    { type: 'resolve_attack', heroId, targetId, stat: statOf(heroId), rollId },
    dice.length ? fixedRng(...dice) : noDice,
  );
}
const statOf = (heroId: string) => (heroId === 'mira' ? 'clever' : 'strong');

/** Ends turns until it is `actorId`'s turn in `round`. */
function toTurn(s: GameState, actorId: string, round = s.combat!.round) {
  for (let i = 0; i < 50; i++) {
    const c = s.combat!;
    if (c.round === round && c.order[c.turn] === actorId) return s;
    s = step(s, { type: 'next_turn' }).state;
  }
  throw new Error(`never reached ${actorId} in round ${round}`);
}

const active = (s: GameState) => s.combat!.order[s.combat!.turn];
const mon = (s: GameState, id: string) => s.combat!.monsters.find((m) => m.id === id)!;
const hp = (s: GameState, id: string) => s.heroes.find((h) => h.id === id)!.hp;

describe('start_combat', () => {
  it.each([
    [1, 2],
    [2, 3],
    [3, 5],
    [4, 6],
  ])('scales three pie goblins for %i heroes to %i', (heroes, goblins) => {
    const s = fight('e-pie-goblins', party(heroes)).state;
    expect(s.combat!.monsters.map((m) => m.monsterId)).toEqual(Array(goblins).fill('goblin'));
    expect(s.combat!.monsters.every((m) => m.hp === 4 && m.hpMax === 4)).toBe(true);
  });

  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 2],
  ])('scales a single boss by the same rule: %i heroes meet %i Grumbold(s)', (heroes, n) => {
    expect(fight('e-grumbold', party(heroes)).state.combat!.monsters).toHaveLength(n);
  });

  it('sets a fixed order, heroes in party order then monsters, and starts round 1 on the first hero', () => {
    const r = fight('e-pie-goblins', party(4));
    expect(r.state.combat!.order).toEqual([
      'pip',
      'mira',
      'wren',
      'bram',
      ...['goblin-1', 'goblin-2', 'goblin-3', 'goblin-4', 'goblin-5', 'goblin-6'],
    ]);
    expect(r.events.slice(1)).toEqual([
      { type: 'round_started', round: 1 },
      { type: 'turn_started', round: 1, actorId: 'pip' },
    ]);
  });

  it('only starts an encounter of the current chapter, and only one at a time', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'start_combat', encounterId: 'e-bramble-wolves' })).toBe(
      'encounter_not_here',
    );
    expect(rejected(s, { type: 'start_combat', encounterId: 'nope' })).toBe('unknown_encounter');
    const started = fight('e-pie-goblins').state;
    expect(rejected(started, { type: 'start_combat', encounterId: 'e-pie-goblins' })).toBe(
      'already_in_combat',
    );
  });
});

describe('turns', () => {
  it('goes hero by hero, then each monster, then a new round', () => {
    let s = fight('e-pie-goblins').state;
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < 6; i++) {
      seen.push(active(s));
      s = step(s, { type: 'next_turn' }).state;
    }
    expect(seen).toEqual(['pip', 'mira', 'goblin-1', 'goblin-2', 'goblin-3', 'pip']);
    expect(s.combat!.round).toBe(2);
  });

  it('skips a knocked-out hero', () => {
    const start = twoHeroes();
    start.heroes[1]!.hp = 0;
    const s = fight('e-pie-goblins', start).state;
    expect(active(step(s, { type: 'next_turn' }).state)).toBe('goblin-1');
  });

  it('rejects rolling, attacking or a monster attack out of turn', () => {
    const s = fight('e-pie-goblins').state;
    expect(rejected(s, { type: 'roll', heroId: 'mira' }, fixedRng(10))).toBe('not_your_turn');
    expect(
      rejected(s, { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'pip' }),
    ).toBe('not_your_turn');
    const rolled = step(s, { type: 'roll', heroId: 'pip' }, fixedRng(10)).state;
    const rollId = rolled.combat!.attackRollId!;
    const later = step(rolled, { type: 'next_turn' }).state;
    expect(
      rejected(later, {
        type: 'resolve_attack',
        heroId: 'pip',
        targetId: 'goblin-1',
        stat: 'strong',
        rollId,
      }),
    ).toBe('not_your_turn');
  });

  it('gives one attack roll per turn', () => {
    const s = step(fight('e-pie-goblins').state, { type: 'roll', heroId: 'pip' }, fixedRng(3));
    expect(rejected(s.state, { type: 'roll', heroId: 'pip' }, fixedRng(20))).toBe(
      'roll_already_made',
    );
  });

  it('rejects an attack with an earlier round’s roll', () => {
    let s = fight('e-pie-goblins').state;
    s = step(s, { type: 'roll', heroId: 'pip' }, fixedRng(20)).state;
    const rollId = s.combat!.attackRollId!;
    s = toTurn(s, 'pip', 2);
    expect(
      rejected(s, {
        type: 'resolve_attack',
        heroId: 'pip',
        targetId: 'goblin-1',
        stat: 'strong',
        rollId,
      }),
    ).toBe('unknown_roll');
  });

  it('rejects attacking with a check’s roll', () => {
    let s = fight('e-pie-goblins').state;
    s = step(s, {
      type: 'request_check',
      heroIds: ['pip'],
      stat: 'quick',
      difficulty: 'normal',
      reason: 'jump the table',
    }).state;
    s = step(s, { type: 'roll', heroId: 'pip' }, fixedRng(20)).state;
    const rollId = s.pendingChecks['pip']!.rollId!;
    expect(
      rejected(s, {
        type: 'resolve_attack',
        heroId: 'pip',
        targetId: 'goblin-1',
        stat: 'strong',
        rollId,
      }),
    ).toBe('not_this_check');
  });

  it('needs a fight for combat commands', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'next_turn' })).toBe('not_in_combat');
    expect(rejected(s, { type: 'end_combat', outcome: 'won' })).toBe('not_in_combat');
    expect(rejected(s, { type: 'roll', heroId: 'pip' }, fixedRng(5))).toBe('no_check_pending');
  });
});

describe('resolve_attack', () => {
  it('hits when d20 + stat meets Defense and does one d6, then passes the turn', () => {
    const r = attack(fight('e-pie-goblins').state, 'pip', 'goblin-1', 7, 3); // 7 + 3 = 10 vs Defense 10
    expect(r.events).toEqual([
      {
        type: 'attack_resolved',
        heroId: 'pip',
        targetId: 'goblin-1',
        stat: 'strong',
        rollId: 'r1',
        d20: 7,
        total: 10,
        defense: 10,
        hit: true,
        damage: 3,
        natural: null,
      },
      { type: 'monster_hurt', monsterId: 'goblin-1', amount: 3, hp: 1, condition: 'Ready to run' },
      { type: 'turn_started', round: 1, actorId: 'mira' },
    ]);
  });

  it('misses below Defense with no damage roll', () => {
    const r = attack(fight('e-pie-goblins').state, 'pip', 'goblin-1', 6);
    expect(r.events[0]).toMatchObject({ hit: false, damage: 0, total: 9 });
    expect(mon(r.state, 'goblin-1').hp).toBe(4);
  });

  it('adds the best weapon bonus, and defeats at 0 HP', () => {
    const start = twoHeroes();
    start.heroes[0]!.items.push('shiny-weapon');
    const r = attack(fight('e-pie-goblins', start).state, 'pip', 'goblin-1', 20, 3);
    expect(r.events[0]).toMatchObject({ damage: 4, natural: 'amazing' });
    expect(mon(r.state, 'goblin-1')).toMatchObject({ hp: 0, status: 'defeated' });
    expect(r.state.combat!.monsters.filter((m) => m.status === 'active')).toHaveLength(2);
  });

  it('rejects a target that is gone', () => {
    let s = attack(fight('e-pie-goblins').state, 'pip', 'goblin-1', 20, 6).state;
    s = step(s, { type: 'roll', heroId: 'mira' }, fixedRng(20)).state;
    expect(
      rejected(s, {
        type: 'resolve_attack',
        heroId: 'mira',
        targetId: 'goblin-1',
        stat: 'clever',
        rollId: s.combat!.attackRollId!,
      }),
    ).toBe('monster_not_fighting');
  });
});

describe('monster_attack', () => {
  it('rolls d20 + Hit against the hero’s Defense and does the monster’s damage', () => {
    const s = toTurn(fight('e-pie-goblins').state, 'goblin-1');
    const r = step(
      s,
      { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'pip' },
      fixedRng(11),
    );
    expect(r.events).toEqual([
      { type: 'monster_attacked', monsterId: 'goblin-1', heroId: 'pip', kind: 'attack', dice: [11], total: 13, target: 13, hit: true, damage: 2, blockedBy: null }, // prettier-ignore
      { type: 'damaged', heroId: 'pip', amount: 2, hp: 10, source: 'monster:goblin-1' },
      { type: 'turn_started', round: 1, actorId: 'goblin-2' },
    ]);
  });

  it('misses below Defense', () => {
    const s = toTurn(fight('e-pie-goblins').state, 'goblin-1');
    const r = step(
      s,
      { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'pip' },
      fixedRng(10),
    );
    expect(r.events[0]).toMatchObject({ hit: false, damage: 0 });
    expect(hp(r.state, 'pip')).toBe(12);
  });

  it('cannot target a knocked-out hero', () => {
    const start = twoHeroes();
    start.heroes[1]!.hp = 0;
    const s = toTurn(fight('e-pie-goblins', start).state, 'goblin-1');
    expect(
      rejected(s, { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'mira' }),
    ).toBe('hero_knocked_out');
  });

  it('autoMiss: an armed Shield Up! turns one hit into a miss', () => {
    let s = fight('e-pie-goblins').state;
    s.combat!.shieldUp = ['pip'];
    s = toTurn(s, 'goblin-1');
    const r = step(
      s,
      { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'pip' },
      fixedRng(19),
    );
    expect(r.events[0]).toMatchObject({ hit: false, damage: 0, blockedBy: 'shield_up' });
    expect(r.state.combat!.shieldUp).toEqual([]);
    const next = step(
      r.state,
      { type: 'monster_attack', monsterId: 'goblin-2', targetHeroId: 'pip' },
      fixedRng(19),
    );
    expect(hp(next.state, 'pip')).toBe(10);
  });
});

describe('adjust_encounter', () => {
  it('miss: the monster’s next attack misses even on a 20', () => {
    let s = step(fight('e-pie-goblins').state, {
      type: 'adjust_encounter',
      lever: 'miss',
      monsterId: 'goblin-1',
    }).state;
    s = toTurn(s, 'goblin-1');
    const r = step(
      s,
      { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'mira' },
      fixedRng(20),
    );
    expect(r.events[0]).toMatchObject({ hit: false, blockedBy: 'adjusted' });
    expect(hp(r.state, 'mira')).toBe(8);
  });

  it('flee: the monster leaves the fight and loses its turn', () => {
    const r = step(fight('e-pie-goblins').state, {
      type: 'adjust_encounter',
      lever: 'flee',
      monsterId: 'goblin-2',
    });
    expect(r.events).toEqual([
      { type: 'encounter_adjusted', lever: 'flee', monsterId: 'goblin-2' },
      { type: 'monster_out', monsterId: 'goblin-2', status: 'fled' },
    ]);
    const s = toTurn(r.state, 'goblin-1');
    const next = step(
      s,
      { type: 'monster_attack', monsterId: 'goblin-1', targetHeroId: 'pip' },
      fixedRng(1),
    );
    expect(active(next.state)).toBe('goblin-3');
  });

  it('reinforce: one more of a kind joins at the end of the order, once per fight', () => {
    const r = step(fight('e-pie-goblins').state, { type: 'adjust_encounter', lever: 'reinforce' });
    expect(r.events).toEqual([
      { type: 'encounter_adjusted', lever: 'reinforce', monsterId: 'goblin-4' },
    ]);
    expect(r.state.combat!.order.at(-1)).toBe('goblin-4');
    expect(
      rejected(r.state, { type: 'adjust_encounter', lever: 'reinforce', monsterId: 'goblin-1' }),
    ).toBe('already_reinforced');
  });

  it('reinforce is refused in a boss fight; flee and miss need a monster', () => {
    const s = fight('e-grumbold', party(2)).state;
    expect(rejected(s, { type: 'adjust_encounter', lever: 'reinforce' })).toBe(
      'no_reinforce_in_boss',
    );
    expect(rejected(s, { type: 'adjust_encounter', lever: 'flee' })).toBe('monster_needed');
  });
});

describe('monster mechanics (Dragonfall Keep)', () => {
  it('fleeWhenLast: the last goblin runs away', () => {
    let s = attack(fight('e-pie-goblins').state, 'pip', 'goblin-1', 15, 4).state;
    const r = attack(s, 'mira', 'goblin-2', 15, 4);
    expect(r.events).toContainEqual({
      type: 'monster_out',
      monsterId: 'goblin-2',
      status: 'defeated',
    });
    expect(r.events).toContainEqual({ type: 'monster_out', monsterId: 'goblin-3', status: 'fled' });
    s = r.state;
    expect(s.combat!.monsters.every((m) => m.status !== 'active')).toBe(true);
  });

  it('fleesAtHp: a monster runs once it is down to that HP', () => {
    const scared = structuredClone(keep);
    scared.monsters.find((m) => m.id === 'goblin')!.behavior.fleesAtHp = 2;
    const start = party(2, scared);
    const r = step(start, { type: 'start_combat', encounterId: 'e-pie-goblins' });
    const hit = attack(r.state, 'pip', 'goblin-1', 15, 2);
    expect(hit.events).toContainEqual({
      type: 'monster_out',
      monsterId: 'goblin-1',
      status: 'fled',
    });
  });

  it('surrendersAtHp: King Mudbelly gives up at 4 HP', () => {
    const s = fight('e-mudbelly-toll').state;
    expect(s.combat!.order).toEqual(['pip', 'mira', 'king-mudbelly-1', 'goblin-1', 'goblin-2']);
    const first = attack(s, 'pip', 'king-mudbelly-1', 15, 6);
    expect(mon(first.state, 'king-mudbelly-1')).toMatchObject({ hp: 6, status: 'active' });
    const second = attack(first.state, 'mira', 'king-mudbelly-1', 15, 2);
    expect(mon(second.state, 'king-mudbelly-1')).toMatchObject({ hp: 4, status: 'surrendered' });
    expect(second.state.combat!.monsters.filter((m) => m.status === 'active')).toHaveLength(2);
  });

  it('invulnerable: Ember can’t be hurt, and the roll stays good for another target', () => {
    const s = step(fight('e-tower-top').state, { type: 'roll', heroId: 'pip' }, fixedRng(20)).state;
    const rollId = s.combat!.attackRollId!;
    const at = (targetId: string) =>
      ({ type: 'resolve_attack', heroId: 'pip', targetId, stat: 'strong', rollId }) as const;
    expect(rejected(s, at('ember-1'))).toBe('cant_be_hurt');
    const r = step(s, at('malgrim-1'), fixedRng(4));
    expect(mon(r.state, 'malgrim-1').hp).toBe(16);
  });

  it('hazardSave: Ember’s fire breath is a Quick save, target 12, or take 3', () => {
    const s = toTurn(fight('e-tower-top').state, 'ember-1');
    const burnt = step(
      s,
      { type: 'monster_attack', monsterId: 'ember-1', targetHeroId: 'mira' },
      fixedRng(5),
    );
    expect(burnt.events[0]).toEqual({
      type: 'monster_attacked',
      monsterId: 'ember-1',
      heroId: 'mira',
      kind: 'save',
      dice: [5],
      total: 6,
      target: 12,
      hit: true,
      damage: 3,
      blockedBy: null,
    });
    expect(hp(burnt.state, 'mira')).toBe(5);
    const dodged = step(
      s,
      { type: 'monster_attack', monsterId: 'ember-1', targetHeroId: 'mira' },
      fixedRng(11),
    );
    expect(dodged.events[0]).toMatchObject({ total: 12, hit: false, damage: 0 });
    expect(hp(dodged.state, 'mira')).toBe(8);
  });

  it('illusionCopy: Malgrim makes one 1-HP copy each round; any hit pops it; copies never act', () => {
    const r = fight('e-tower-top');
    expect(r.events).toContainEqual({
      type: 'illusion_made',
      monsterId: 'malgrim-2',
      copyOf: 'malgrim-1',
    });
    expect(mon(r.state, 'malgrim-2')).toMatchObject({ hp: 1, copyOf: 'malgrim-1' });
    expect(r.state.combat!.order).toEqual(['pip', 'mira', 'malgrim-1', 'ember-1']);
    const popped = attack(r.state, 'pip', 'malgrim-2', 10); // 10 + 3 = 13 vs Malgrim's Defense 13
    expect(popped.events).toContainEqual({
      type: 'monster_out',
      monsterId: 'malgrim-2',
      status: 'defeated',
    });
    const round2 = toTurn(popped.state, 'pip', 2);
    expect(mon(round2, 'malgrim-3')).toMatchObject({ status: 'active', copyOf: 'malgrim-1' });
    expect(round2.combat!.monsters.filter((m) => m.copyOf)).toHaveLength(2);
  });

  it('illusionCopy: copies vanish when Malgrim is beaten', () => {
    const s = fight('e-tower-top').state;
    mon(s, 'malgrim-1').hp = 2;
    const r = attack(s, 'pip', 'malgrim-1', 15, 2);
    expect(r.events).toContainEqual({
      type: 'monster_out',
      monsterId: 'malgrim-2',
      status: 'defeated',
    });
  });

  it('rebuild: a skeleton falls apart and stands up again 2 rounds later', () => {
    const r = attack(fight('e-skeleton-gate').state, 'pip', 'skeleton-guard-1', 15, 6);
    expect(mon(r.state, 'skeleton-guard-1')).toMatchObject({
      hp: 0,
      status: 'fallen',
      rebuildIn: 2,
    });
    let s = toTurn(r.state, 'pip', 2);
    expect(mon(s, 'skeleton-guard-1')).toMatchObject({ status: 'fallen', rebuildIn: 1 });
    expect(active(toTurn(s, 'skeleton-guard-2'))).toBe('skeleton-guard-2'); // still skipped
    s = toTurn(s, 'pip', 3);
    expect(mon(s, 'skeleton-guard-1')).toMatchObject({ hp: 6, status: 'active', rebuildIn: null });
  });

  it('rebuild: grabbing its skull keeps it down', () => {
    const r = attack(fight('e-skeleton-gate').state, 'pip', 'skeleton-guard-1', 15, 6);
    const grabbed = step(r.state, { type: 'trigger_mechanic', monsterId: 'skeleton-guard-1' });
    expect(grabbed.events).toEqual([
      { type: 'monster_out', monsterId: 'skeleton-guard-1', status: 'defeated' },
    ]);
    expect(mon(toTurn(grabbed.state, 'pip', 4), 'skeleton-guard-1').status).toBe('defeated');
    expect(rejected(r.state, { type: 'trigger_mechanic', monsterId: 'skeleton-guard-2' })).toBe(
      'monster_not_fighting',
    );
  });

  it('fleeFrom: bright light scatters the whole bat swarm; noise is not their trigger', () => {
    const s = fight('e-bat-swarm').state;
    expect(s.combat!.monsters).toHaveLength(4);
    const r = step(s, { type: 'trigger_mechanic', monsterId: 'giant-bat-1', trigger: 'light' });
    expect(r.state.combat!.monsters.every((m) => m.status === 'fled')).toBe(true);
    expect(
      rejected(s, { type: 'trigger_mechanic', monsterId: 'giant-bat-1', trigger: 'noise' }),
    ).toBe('no_such_mechanic');
  });

  it('advantageToDodge: the enchanted armor keeps the lower of two d20s', () => {
    const s = toTurn(fight('e-enchanted-armor').state, 'enchanted-armor-1');
    const missed = step(
      s,
      { type: 'monster_attack', monsterId: 'enchanted-armor-1', targetHeroId: 'pip' },
      fixedRng(18, 4),
    );
    expect(missed.events[0]).toMatchObject({ dice: [18, 4], total: 7, hit: false });
    const hit = step(
      s,
      { type: 'monster_attack', monsterId: 'enchanted-armor-1', targetHeroId: 'pip' },
      fixedRng(15, 12),
    );
    expect(hit.events[0]).toMatchObject({ total: 15, hit: true, damage: 3 });
  });

  it('pacifiedBy: Grumbold stops fighting for cheese; goblins don’t care', () => {
    const s = fight('e-grumbold').state;
    const r = step(s, { type: 'trigger_mechanic', monsterId: 'grumbold-1' });
    expect(r.events).toEqual([
      { type: 'monster_out', monsterId: 'grumbold-1', status: 'pacified' },
    ]);
    const goblins = fight('e-pie-goblins').state;
    expect(rejected(goblins, { type: 'trigger_mechanic', monsterId: 'goblin-1' })).toBe(
      'no_such_mechanic',
    );
  });
});

describe('end_combat', () => {
  it('ends the fight, gives per-fight moves back and keeps per-rest ones used', () => {
    const s = fight('e-pie-goblins').state;
    for (const m of s.heroes[0]!.moves) m.used = 1; // Shield Up! (per fight), Mighty Swing (per rest)
    const r = step(s, { type: 'end_combat', outcome: 'befriended' });
    expect(r.state.combat).toBeNull();
    expect(r.state.heroes[0]!.moves.map((m) => [m.id, m.used])).toEqual([
      ['mighty-swing', 1],
      ['shield-up', 0],
    ]);
    expect(r.events).toEqual([
      { type: 'combat_ended', encounterId: 'e-pie-goblins', outcome: 'befriended' },
    ]);
    expect(
      step(r.state, { type: 'rest', kind: 'short' }, fixedRng(1, 1)).events.at(-1),
    ).toMatchObject({
      type: 'rested',
    });
  });
});

describe('the turn moves on when the actor can no longer act', () => {
  it('a monster sent fleeing on its own turn', () => {
    const s = toTurn(fight('e-pie-goblins').state, 'goblin-1');
    const r = step(s, { type: 'adjust_encounter', lever: 'flee', monsterId: 'goblin-1' });
    expect(active(r.state)).toBe('goblin-2');
    expect(r.events.at(-1)).toEqual({ type: 'turn_started', round: 1, actorId: 'goblin-2' });
  });

  it('Grumbold pacified on his own turn', () => {
    const s = toTurn(fight('e-grumbold').state, 'grumbold-1');
    const r = step(s, { type: 'trigger_mechanic', monsterId: 'grumbold-1' });
    expect([r.state.combat!.round, active(r.state)]).toEqual([2, 'pip']);
  });

  it('a hero knocked out by a hazard on their own turn', () => {
    const start = twoHeroes();
    start.heroes[0]!.hp = 2;
    const s = fight('e-pie-goblins', start).state;
    const r = step(s, { type: 'apply_damage', targetId: 'pip', amount: 2, source: 'falling pie' });
    expect(active(r.state)).toBe('mira');
  });
});

describe('end_combat outcomes', () => {
  it('rejects `won` while a monster is still fighting', () => {
    const s = fight('e-pie-goblins').state;
    expect(rejected(s, { type: 'end_combat', outcome: 'won' })).toBe('monsters_still_fighting');
  });

  it('accepts `won` once every monster is out', () => {
    let s = attack(fight('e-pie-goblins').state, 'pip', 'goblin-1', 15, 4).state;
    s = attack(s, 'mira', 'goblin-2', 15, 4).state; // goblin-3 runs as the last one
    expect(step(s, { type: 'end_combat', outcome: 'won' }).state.combat).toBeNull();
  });
});

describe('monsterCondition', () => {
  it.each([
    [4, 4, 'Fine'],
    [3, 4, 'Scratched'],
    [2, 4, 'Wobbly'],
    [1, 4, 'Ready to run'],
    [16, 20, 'Fine'],
    [15, 20, 'Scratched'],
    [10, 20, 'Wobbly'],
    [5, 20, 'Ready to run'],
  ])('%i of %i HP reads %s', (now, max, words) => {
    expect(monsterCondition(now, max)).toBe(words);
  });
});

describe('a whole seeded fight', () => {
  function play(seed: number) {
    const rng = seededRng(seed);
    let s = fight('e-bramble-wolves').state;
    const log: GameEvent[] = [];
    for (let i = 0; i < 200 && s.combat!.monsters.some((m) => m.status === 'active'); i++) {
      const c = s.combat!;
      const id = c.order[c.turn]!;
      const target = c.monsters.find((m) => m.status === 'active')!;
      let r;
      if (s.heroes.some((h) => h.id === id)) {
        s = step(s, { type: 'roll', heroId: id }, rng).state;
        const cmd = { type: 'resolve_attack', heroId: id, targetId: target.id, stat: statOf(id), rollId: s.combat!.attackRollId! } as const; // prettier-ignore
        r = step(s, cmd, rng);
      } else {
        const hero = s.heroes.find((h) => h.hp > 0)!;
        r = step(s, { type: 'monster_attack', monsterId: id, targetHeroId: hero.id }, rng);
      }
      s = r.state;
      log.push(...r.events);
    }
    return { s, log };
  }

  it('runs to the end and gives the same result for the same seed', () => {
    const a = play(42);
    expect(a.s.combat!.monsters.every((m) => m.status !== 'active')).toBe(true);
    expect(play(42)).toEqual(a);
  });
});
