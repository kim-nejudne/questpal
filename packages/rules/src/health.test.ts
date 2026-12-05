// Health: apply_damage, heal, help_up, rest and both heroes down (spec §7.5, §7.6; Handbook "Hit points").
import { describe, expect, it } from 'vitest';
import { apply, hazardMax, type ApplyResult, type GameEvent } from './apply.js';
import { keep, twoHeroes } from './dragonfall.fixture.js';
import { fixedRng, type Rng } from './rng.js';
import { newGame, newHero, type GameState } from './state.js';

const noDice: Rng = () => {
  throw new Error('no die should be rolled');
};

function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if ('rejected' in r) throw new Error(`rejected: ${r.rejected}`);
  return r;
}

const hp = (s: GameState, id: string) => s.heroes.find((h) => h.id === id)!.hp;

/** Sets heroes' HP directly, standing in for earlier fights. */
function withHp(hps: Record<string, number>, state = twoHeroes()) {
  for (const h of state.heroes) if (h.id in hps) h.hp = hps[h.id]!;
  return state;
}

describe('newGame', () => {
  it('newHero: a level-1 hero with its archetype’s stat line, moves, gear and gold, sharing nothing with the campaign', () => {
    const campaign = structuredClone(keep);
    const wizard = campaign.archetypes.find((a) => a.archetype === 'brain')!;
    const h = newHero(campaign, { id: 'h9', name: 'Zed', archetype: 'brain' });
    expect(h).toMatchObject({ id: 'h9', name: 'Zed', level: 1, hp: wizard.hp, hpMax: wizard.hp, defense: wizard.defense, stats: wizard.stats, gold: wizard.startingGold, items: wizard.startingGear, tokens: 0 }); // prettier-ignore
    expect(h.moves).toEqual(
      wizard.moves.map((m) => ({ id: m.id, usage: m.usage, used: 0, max: 1 })),
    );
    h.items.push('rope');
    h.stats.clever = 9;
    expect(wizard.startingGear).not.toContain('rope');
    expect(wizard.stats.clever).toBe(3);
    expect(() => newHero({ ...campaign, archetypes: [] }, { id: 'x', name: 'X', archetype: 'brain' })).toThrow(); // prettier-ignore
  });

  it('builds heroes from the Handbook sheets (Knight 12 HP, Wizard 8 HP, a potion each)', () => {
    const s = twoHeroes();
    expect(s.chapterId).toBe('ch1');
    expect(s.heroes[0]).toMatchObject({
      hp: 12,
      hpMax: 12,
      defense: 13,
      gold: 5,
      stats: { strong: 3 },
    });
    expect(s.heroes[1]).toMatchObject({ hp: 8, hpMax: 8, defense: 11 });
    expect(s.heroes[1]!.items).toContain('potion');
    expect(s.heroes[0]!.moves.find((m) => m.id === 'mighty-swing')).toEqual({
      id: 'mighty-swing',
      usage: 'per-rest',
      used: 0,
      max: 1,
    });
  });
});

describe('apply_damage', () => {
  it('takes HP away', () => {
    const r = ok(
      apply(
        twoHeroes(),
        { type: 'apply_damage', targetId: 'pip', amount: 3, source: 'rockslide' },
        noDice,
      ),
    );
    expect(hp(r.state, 'pip')).toBe(9);
    expect(r.events).toEqual([
      { type: 'damaged', heroId: 'pip', amount: 3, hp: 9, source: 'rockslide' },
    ]);
  });

  it('clamps at 0 and knocks the hero out, not gone', () => {
    const r = ok(
      apply(
        withHp({ mira: 2 }),
        { type: 'apply_damage', targetId: 'mira', amount: 3, source: 'falling rocks' },
        noDice,
      ),
    );
    expect(hp(r.state, 'mira')).toBe(0);
    expect(r.events.map((e) => e.type)).toEqual(['damaged', 'knocked_out']);
  });

  it('allows up to 2 + chapter number per hit (3 in chapter 1, 7 in chapter 5)', () => {
    const s = twoHeroes();
    expect(hazardMax(s)).toBe(3);
    expect(
      apply(s, { type: 'apply_damage', targetId: 'pip', amount: 4, source: 'trap' }, noDice),
    ).toMatchObject({
      rejected: 'damage_over_hazard_max',
    });
    expect(hazardMax({ ...s, chapterId: 'ch5' })).toBe(7);
  });

  it('rejects zero, negative and fractional damage', () => {
    for (const amount of [0, -2, 1.5]) {
      expect(
        apply(twoHeroes(), { type: 'apply_damage', targetId: 'pip', amount, source: 'x' }, noDice),
      ).toMatchObject({
        rejected: 'bad_amount',
      });
    }
  });

  it('rejects damage to a knocked-out hero', () => {
    expect(
      apply(
        withHp({ mira: 0 }),
        { type: 'apply_damage', targetId: 'mira', amount: 1, source: 'x' },
        noDice,
      ),
    ).toMatchObject({ rejected: 'hero_knocked_out' });
  });
});

describe('both heroes down', () => {
  it('wakes everyone with 1 HP, rescued or captured, and the story continues', () => {
    const r = ok(
      apply(
        withHp({ pip: 0, mira: 1 }),
        { type: 'apply_damage', targetId: 'mira', amount: 2, source: 'goblin' },
        noDice,
      ),
    );
    expect(r.events.map((e) => e.type)).toEqual(['damaged', 'knocked_out', 'party_down']);
    expect(r.events[2]).toEqual({
      type: 'party_down',
      outcome: 'rescued_or_captured',
      heroIds: ['pip', 'mira'],
    });
    expect(r.state.heroes.map((h) => h.hp)).toEqual([1, 1]);
  });

  it('does not fire while one hero is still up', () => {
    const r = ok(
      apply(
        withHp({ mira: 1 }),
        { type: 'apply_damage', targetId: 'mira', amount: 1, source: 'bat' },
        noDice,
      ),
    );
    expect(r.events.map((e) => e.type)).not.toContain('party_down');
  });
});

describe('heal', () => {
  it("drinks the hero's own potion: heals 6, never past max HP, and uses the potion up", () => {
    const r = ok(
      apply(
        withHp({ pip: 4 }),
        { type: 'heal', heroId: 'pip', source: { kind: 'potion', itemId: 'potion' } },
        noDice,
      ),
    );
    expect(hp(r.state, 'pip')).toBe(10);
    expect(r.state.heroes[0]!.items).not.toContain('potion');
    expect(r.events).toContainEqual({
      type: 'healed',
      heroId: 'pip',
      amount: 6,
      hp: 10,
      source: 'potion:potion',
    });

    const near = ok(
      apply(
        withHp({ mira: 6 }),
        { type: 'heal', heroId: 'mira', source: { kind: 'potion', itemId: 'potion' } },
        noDice,
      ),
    );
    expect(hp(near.state, 'mira')).toBe(8);
    expect(near.events).toContainEqual(
      expect.objectContaining({ type: 'healed', amount: 2, hp: 8 }),
    );
  });

  it("wakes a knocked-out hero with a friend's potion", () => {
    const r = ok(
      apply(
        withHp({ mira: 0 }),
        {
          type: 'heal',
          heroId: 'mira',
          source: { kind: 'potion', itemId: 'potion', fromHeroId: 'pip' },
        },
        noDice,
      ),
    );
    expect(hp(r.state, 'mira')).toBe(6);
    expect(r.state.heroes[0]!.items).not.toContain('potion');
    expect(r.state.heroes[1]!.items).toContain('potion');
  });

  it('rejects overheal: a hero at full HP', () => {
    expect(
      apply(
        twoHeroes(),
        { type: 'heal', heroId: 'pip', source: { kind: 'potion', itemId: 'potion' } },
        noDice,
      ),
    ).toMatchObject({ rejected: 'already_full_hp' });
  });

  it('rejects a potion the hero does not own, and an item that is not a potion', () => {
    const used = ok(
      apply(
        withHp({ pip: 4 }),
        { type: 'heal', heroId: 'pip', source: { kind: 'potion', itemId: 'potion' } },
        noDice,
      ),
    ).state;
    expect(
      apply(
        used,
        { type: 'heal', heroId: 'pip', source: { kind: 'potion', itemId: 'potion' } },
        noDice,
      ),
    ).toMatchObject({
      rejected: 'item_not_owned',
    });
    expect(
      apply(
        withHp({ pip: 4 }),
        { type: 'heal', heroId: 'pip', source: { kind: 'potion', itemId: 'rope' } },
        noDice,
      ),
    ).toMatchObject({
      rejected: 'not_a_healing_potion',
    });
  });

  it('lets a friendly NPC heal up to a d6', () => {
    const r = ok(
      apply(
        withHp({ pip: 2 }),
        {
          type: 'heal',
          heroId: 'pip',
          source: { kind: 'npc', npcId: 'grandma-fern', amount: 'd6' },
        },
        fixedRng(4),
      ),
    );
    expect(hp(r.state, 'pip')).toBe(6);
    expect(
      apply(
        withHp({ pip: 2 }),
        { type: 'heal', heroId: 'pip', source: { kind: 'npc', npcId: 'grandma-fern', amount: 7 } },
        noDice,
      ),
    ).toMatchObject({ rejected: 'heal_too_big' });
    expect(
      apply(
        withHp({ pip: 2 }),
        { type: 'heal', heroId: 'pip', source: { kind: 'npc', npcId: 'nobody', amount: 2 } },
        noDice,
      ),
    ).toMatchObject({ rejected: 'unknown_npc' });
  });

  it('rejects a heal from an unfriendly NPC', () => {
    const grumpy = structuredClone(keep);
    grumpy.npcs[0]!.friendly = false;
    const s = withHp(
      { pip: 2 },
      newGame(grumpy, {
        ageGroup: '9-10',
        heroes: [{ id: 'pip', name: 'Pip', archetype: 'protector' }],
      }),
    );
    expect(
      apply(
        s,
        {
          type: 'heal',
          heroId: 'pip',
          source: { kind: 'npc', npcId: grumpy.npcs[0]!.id, amount: 2 },
        },
        noDice,
      ),
    ).toMatchObject({ rejected: 'npc_not_friendly' });
  });

  it('heals through a healing move, uses it up, and rejects a move that cannot heal', () => {
    const healer = structuredClone(keep);
    healer.archetypes
      .find((a) => a.archetype === 'brain')!
      .moves.push({
        id: 'mend',
        name: 'Mend',
        usage: 'per-rest',
        effect: { type: 'heal', amount: 'd6' },
        public: { description: 'Heal a friend.' },
      });
    const base = newGame(healer, {
      ageGroup: '9-10',
      heroes: [
        { id: 'pip', name: 'Sir Pip', archetype: 'protector' },
        { id: 'mira', name: 'Mira', archetype: 'brain' },
      ],
    });
    const mend = {
      type: 'heal',
      heroId: 'pip',
      source: { kind: 'move', heroId: 'mira', moveId: 'mend' },
    } as const;
    const r = ok(apply(withHp({ pip: 3 }, base), mend, fixedRng(5)));
    expect(hp(r.state, 'pip')).toBe(8);
    expect(r.events).toContainEqual({
      type: 'move_used',
      heroId: 'mira',
      moveId: 'mend',
      usesLeft: 0,
    });
    expect(apply(r.state, mend, fixedRng(5))).toMatchObject({ rejected: 'no_uses_left' });
    expect(
      apply(
        withHp({ pip: 3 }, base),
        {
          type: 'heal',
          heroId: 'pip',
          source: { kind: 'move', heroId: 'mira', moveId: 'fireball' },
        },
        noDice,
      ),
    ).toMatchObject({ rejected: 'not_a_healing_move' });
  });
});

describe('help_up', () => {
  it('brings a knocked-out hero back with 1 HP', () => {
    const r = ok(apply(withHp({ mira: 0 }), { type: 'help_up', heroId: 'mira' }, noDice));
    expect(hp(r.state, 'mira')).toBe(1);
    expect(r.events).toEqual([{ type: 'helped_up', heroId: 'mira', hp: 1 }]);
  });

  it('rejects helping up a hero who is not knocked out', () => {
    expect(apply(twoHeroes(), { type: 'help_up', heroId: 'mira' }, noDice)).toMatchObject({
      rejected: 'not_knocked_out',
    });
  });
});

describe('rest', () => {
  function usedUp() {
    const s = withHp({ pip: 3, mira: 7 });
    for (const h of s.heroes) for (const m of h.moves) if (m.usage !== 'any') m.used = 1;
    return s;
  }

  it('snack break (short): heals one d6 each, capped at max HP, and keeps moves used', () => {
    const r = ok(apply(usedUp(), { type: 'rest', kind: 'short' }, fixedRng(4, 4)));
    expect(r.state.heroes.map((h) => h.hp)).toEqual([7, 8]);
    expect(r.state.heroes[0]!.moves.find((m) => m.id === 'mighty-swing')!.used).toBe(1);
    expect(r.events.at(-1)).toEqual({ type: 'rested', kind: 'short', movesReset: false });
  });

  it('sleep at an inn (long): heals all HP and resets once-per-rest moves only', () => {
    const r = ok(apply(usedUp(), { type: 'rest', kind: 'long' }, noDice));
    expect(r.state.heroes.map((h) => h.hp)).toEqual([12, 8]);
    const pip = r.state.heroes[0]!;
    expect(pip.moves.find((m) => m.id === 'mighty-swing')!.used).toBe(0);
    expect(pip.moves.find((m) => m.id === 'shield-up')!.used).toBe(1); // per fight, not per rest
    expect(r.events.at(-1)).toEqual({ type: 'rested', kind: 'long', movesReset: true });
  });

  it('wakes a knocked-out hero, since resting heals everyone', () => {
    const r = ok(apply(withHp({ mira: 0 }), { type: 'rest', kind: 'short' }, fixedRng(3)));
    expect(hp(r.state, 'mira')).toBe(3);
  });

  it('rejects resting in a fight', () => {
    const s = ok(
      apply(twoHeroes(), { type: 'start_combat', encounterId: 'e-pie-goblins' }, noDice),
    );
    expect(apply(s.state, { type: 'rest', kind: 'short' }, noDice)).toMatchObject({
      rejected: 'in_combat',
    });
  });
});
