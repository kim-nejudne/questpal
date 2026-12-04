// Dragonfall Keep, the first regression fixture (spec §5.3): the Binder and Handbook as a Campaign.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Campaign } from './campaign.js';
import { validateCampaign } from './validate-campaign.js';

// SPEC-QUESTION: numbers the Binder leaves out (Ember's placeholders, counts, loot) are DECISIONS 31.

const json = JSON.parse(
  readFileSync(new URL('../fixtures/dragonfall-keep.json', import.meta.url), 'utf8'),
) as unknown;
const keep = Campaign.parse(json);

describe('Dragonfall Keep fixture', () => {
  it('passes validate-campaign with zero issues', () => {
    expect(validateCampaign(keep)).toEqual([]);
  });

  it('has the §5.3 meta', () => {
    expect(keep.meta).toMatchObject({
      title: 'Dragonfall Keep',
      themeId: 'fantasy',
      ageRange: { min: 7, max: 11 },
      length: 'full',
      tone: 'adventurous',
      source: 'library',
    });
    expect(keep.world.name).toBe('Brightvale');
    expect(keep.world.dmOnly.bigSecret).toMatch(/Malgrim.*Shadow Collar.*Ember/);
  });

  it('has the five chapters in order', () => {
    expect(keep.chapters.map((c) => [c.number, c.title])).toEqual([
      [1, 'Trouble in Oakhollow'],
      [2, 'The Whispering Woods'],
      [3, 'The Crystal Caves'],
      [4, 'Mudbelly Bridge'],
      [5, 'Dragonfall Keep'],
    ]);
  });

  it('has the six locations and eight NPCs', () => {
    expect(keep.locations.map((l) => l.name)).toEqual([
      'Oakhollow',
      'Whisperwood',
      'Crystal Caves',
      'Mudbelly Bridge',
      'Dragonfall Keep',
      'Castle Brightvale',
    ]);
    expect(keep.npcs.map((n) => n.name)).toEqual([
      'Mayor Bumble',
      'Pip',
      'Professor Hoot',
      'Grandma Fern',
      'Grumbold',
      'King Mudbelly',
      'Queen Rosalind',
      'Ember',
    ]);
  });

  it('has the nine Binder monsters with their numbers and mechanics', () => {
    const rows = keep.monsters.map((m) => [
      m.name,
      m.behavior.invulnerable ? null : [m.hp, m.defense, m.hit],
      m.damage,
      m.special.mechanic ?? null,
      m.behavior,
    ]);
    expect(rows).toEqual([
      ['Goblin', [4, 10, 2], 2, { type: 'fleeWhenLast' }, {}],
      ['Giant bat', [3, 12, 3], 1, { type: 'fleeFrom', trigger: 'light' }, {}],
      ['Bramble Wolf', [6, 11, 3], 2, null, {}], // crumbles: flavor only (DECISIONS 31)
      [
        'Skeleton guard',
        [6, 12, 3],
        3,
        { type: 'rebuild', turns: 2, preventedBy: 'grabbing its skull' },
        {},
      ],
      ['Enchanted armor', [10, 14, 3], 3, { type: 'advantageToDodge' }, {}],
      ['King Mudbelly', [12, 12, 3], 3, null, { surrendersAtHp: 4 }],
      ['Grumbold the troll', [20, 11, 4], 4, { type: 'pacifiedBy', item: 'cheese' }, {}],
      ['Malgrim', [20, 13, 4], 3, { type: 'illusionCopy', perRound: 1, copyHp: 1 }, {}],
      [
        'Ember (collared)',
        null,
        3,
        { type: 'hazardSave', stat: 'quick', target: 12, damage: 3 },
        { invulnerable: true },
      ],
    ]);
  });

  it('has the boss encounters with their other ways to win', () => {
    const boss = keep.encounters.filter((e) => e.difficulty === 'boss');
    expect(boss.map((e) => [e.chapterId, e.monsters.map((m) => m.monsterId)])).toEqual([
      ['ch3', ['grumbold']],
      ['ch4', ['king-mudbelly', 'goblin']],
      ['ch5', ['malgrim', 'ember']],
    ]);
    expect(boss[0]!.alternativeSolutions).toEqual([
      'Offer cheese',
      'Tell a good joke',
      'Win a game of riddles',
    ]);
    expect(boss[1]!.alternativeSolutions).toEqual([
      'Pay the toll: something shiny, something smelly and a song',
      'Sneak past',
      'Outsmart him',
    ]);
  });

  it('has the Handbook heroes, the shop and the eight magic items', () => {
    expect(keep.archetypes.map((a) => [a.themedName, a.startingGold])).toEqual([
      ['Knight', 5],
      ['Ranger', 5],
      ['Rogue', 10],
      ['Wizard', 5],
    ]);
    expect(keep.archetypes.map((a) => a.moves.map((m) => [m.name, m.effect.type]))).toEqual([
      [
        ['Mighty Swing', 'extraDamageDice'],
        ['Shield Up!', 'autoMiss'],
      ],
      [
        ['Sharp Shot', 'rangedAttack'],
        ['Animal Friend', 'petAssist'],
      ],
      [
        ['Sneaky', 'advantageOn'],
        ['Surprise Strike', 'extraDamageDice'],
      ],
      [
        ['Magic Spark', 'rangedAttack'],
        ['Fireball', 'aoeDamage'],
        ['Little Magic', 'flavor'],
      ],
    ]);
    const item = (id: string) => keep.items.find((i) => i.id === id)!;
    expect(keep.shop.itemIds.map((id) => [id, item(id).price])).toEqual([
      ['potion', 5],
      ['rope', 1],
      ['torch', 1],
      ['snacks', 1],
      ['shiny-weapon', 15],
    ]);
    expect(item('potion').effect).toEqual({ type: 'heal', amount: 6 });
    expect(item('shiny-weapon').effect).toEqual({ type: 'damageBonus', amount: 1 });
    expect(
      keep.items.filter((i) => i.kind === 'magic').map((i) => [i.name, i.effect.type]),
    ).toEqual([
      ['Lucky Coin', 'reroll'],
      ['Bag of Endless Snacks', 'flavor'],
      ['Owl Feather', 'flavor'],
      ['Glowstone Sword', 'damageBonus'],
      ['Boots of Bouncing', 'flavor'],
      ['Goblin Crown', 'flavor'],
      ['Cloak of Shadows', 'advantageOn'],
      ["Ember's Scale", 'flavor'],
    ]);
  });

  it('has the four clues and the ending with three sequel hooks', () => {
    expect(keep.clues.map((c) => c.chapterId)).toEqual(['ch1', 'ch2', 'ch3', 'ch3']);
    expect(keep.ending.dmOnly.sequelHooks).toHaveLength(3);
  });
});
