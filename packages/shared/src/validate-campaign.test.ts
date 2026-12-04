import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { Campaign } from './campaign.js';
import { minimalOneShot } from './one-shot.fixture.js';
import { SIZE_CAPS, estimateTokens, monsterBand, validateCampaign } from './validate-campaign.js';

type Draft = z.input<typeof Campaign>;

// Parses the minimal one-shot after `edit` changes it, so every case is a schema-valid campaign.
function campaign(edit: (c: Draft) => void = () => {}): Campaign {
  const c: Draft = minimalOneShot() as Draft;
  edit(c);
  return Campaign.parse(c);
}

const place = (id: string, connections: string[]) => ({
  id,
  name: id,
  chapterId: 'ch1',
  connections,
  public: { description: 'A small place.' },
  dmOnly: { notes: 'Nothing here.' },
});

const magicItem = (id: string) => ({
  id,
  name: id,
  kind: 'magic' as const,
  effect: { type: 'flavor' as const, text: 'It glows.' },
  public: { description: 'It glows.' },
  dmOnly: { whereFound: 'Chapter 1' },
});

describe('validateCampaign', () => {
  it('finds no issues in a sound one-shot', () => {
    expect(validateCampaign(campaign())).toEqual([]);
  });

  describe('dangling IDs', () => {
    it.each<[string, (c: Draft) => void]>([
      ['archetypes.0.startingGear.0', (c) => (c.archetypes[0]!.startingGear = ['nope'])],
      ['locations.0.chapterId', (c) => (c.locations[0]!.chapterId = 'nope')],
      ['locations.0.connections.0', (c) => (c.locations[0]!.connections = ['nope'])],
      ['chapters.0.lootBudget.itemIds.0', (c) => (c.chapters[0]!.lootBudget.itemIds = ['nope'])],
      [
        'chapters.0.dmOnly.scenes.0.encounterId',
        (c) => (c.chapters[0]!.dmOnly.scenes[0]!.encounterId = 'nope'),
      ],
      [
        'chapters.0.dmOnly.scenes.0.clueId',
        (c) => Object.assign(c.chapters[0]!.dmOnly.scenes[0]!, { clueId: 'nope' }),
      ],
      ['encounters.0.chapterId', (c) => (c.encounters[0]!.chapterId = 'nope')],
      [
        'encounters.0.monsters.0.monsterId',
        (c) => (c.encounters[0]!.monsters[0]!.monsterId = 'nope'),
      ],
      ['shop.itemIds.0', (c) => (c.shop.itemIds = ['nope'])],
      ['clues.0.chapterId', (c) => (c.clues[0]!.chapterId = 'nope')],
    ])('%s', (path, edit) => {
      expect(validateCampaign(campaign(edit))).toEqual([{ kind: 'dangling-id', path, id: 'nope' }]);
    });
  });

  it('reports a duplicate ID', () => {
    const c = campaign((c) => c.npcs.push({ ...c.npcs[0]! }));
    expect(validateCampaign(c)).toEqual([{ kind: 'duplicate-id', path: 'npcs.1.id', id: 'baker' }]);
  });

  it('reports each location the first cannot reach, following connections both ways', () => {
    const c = campaign((c) => c.locations.push(place('cave', ['village']), place('island', [])));
    expect(validateCampaign(c)).toEqual([
      { kind: 'disconnected-location', path: 'locations.2', id: 'island' },
    ]);
  });

  describe('archetypes against the §5.1 table', () => {
    it.each<['stats' | 'hp' | 'defense' | 'moves', (c: Draft) => void]>([
      ['stats', (c) => (c.archetypes[0]!.stats = { strong: 4, quick: 1, clever: 0 })],
      ['hp', (c) => (c.archetypes[1]!.hp = 11)],
      ['defense', (c) => (c.archetypes[2]!.defense = 14)],
      ['moves', (c) => (c.archetypes[3]!.moves[1]!.usage = 'any')],
      [
        'moves',
        (c) => (c.archetypes[3]!.moves[1]!.effect = { type: 'aoeDamage', targets: 9, dice: 'd6' }),
      ],
      ['moves', (c) => c.archetypes[3]!.moves.pop()],
    ])('%s', (field, edit) => {
      const issues = validateCampaign(campaign(edit));
      expect(issues).toEqual([
        { kind: 'archetype-mismatch', path: expect.stringMatching(`\\.${field}$`), field },
      ]);
    });

    it('ignores move order, names and flavor wording', () => {
      const c = campaign((c) => {
        const brain = c.archetypes[3]!;
        brain.moves.reverse();
        brain.moves[0]!.effect = { type: 'flavor', text: 'Tiny sparkles' };
        brain.moves[0]!.name = 'Little Magic';
      });
      expect(validateCampaign(c)).toEqual([]);
    });
  });

  describe('monster bands for chapter level', () => {
    it('reports a stat above the band for chapter 1', () => {
      const c = campaign((c) => (c.monsters[0]!.hp = 40));
      expect(validateCampaign(c)).toEqual([
        {
          kind: 'monster-out-of-band',
          path: 'monsters.0.hp',
          level: 1,
          boss: false,
          value: 40,
          min: 1,
          max: 8,
        },
      ]);
    });

    it('gives bosses a higher ceiling', () => {
      const big = (c: Draft) => (c.monsters[0]!.hp = 12);
      expect(validateCampaign(campaign(big))).toHaveLength(1);
      const boss = campaign((c) => {
        big(c);
        c.encounters[0]!.difficulty = 'boss';
      });
      expect(validateCampaign(boss)).toEqual([]);
    });

    it('uses the chapter number as the level', () => {
      const c = campaign((c) => {
        c.monsters[0]!.hit = 4;
        c.chapters[0]!.number = 3;
      });
      expect(validateCampaign(c)).toEqual([]);
      expect(monsterBand(1, false).hit.max).toBeLessThan(4);
    });

    it('checks only the damage of an invulnerable monster', () => {
      const c = campaign((c) => {
        Object.assign(c.monsters[0]!, { hp: 1, defense: 1, hit: 0, damage: 9 });
        c.monsters[0]!.behavior = { invulnerable: true };
      });
      expect(validateCampaign(c)).toEqual([
        {
          kind: 'monster-out-of-band',
          path: 'monsters.0.damage',
          level: 1,
          boss: false,
          value: 9,
          min: 1,
          max: 2,
        },
      ]);
    });

    it("fits Dragonfall Keep's Binder numbers at their chapters", () => {
      const binder: [number, boolean, Record<'hp' | 'defense' | 'hit' | 'damage', number>][] = [
        [1, false, { hp: 4, defense: 10, hit: 2, damage: 2 }], // goblin
        [2, false, { hp: 6, defense: 11, hit: 3, damage: 2 }], // bramble wolf
        [3, false, { hp: 3, defense: 12, hit: 3, damage: 1 }], // giant bat
        [3, true, { hp: 20, defense: 11, hit: 4, damage: 4 }], // Grumbold
        [4, true, { hp: 12, defense: 12, hit: 3, damage: 3 }], // King Mudbelly
        [4, true, { hp: 4, defense: 10, hit: 2, damage: 2 }], // his goblins
        [5, false, { hp: 6, defense: 12, hit: 3, damage: 3 }], // skeleton guard
        [5, false, { hp: 10, defense: 14, hit: 3, damage: 3 }], // enchanted armor
        [5, true, { hp: 20, defense: 13, hit: 4, damage: 3 }], // Malgrim
      ];
      for (const [level, boss, stats] of binder) {
        const band = monsterBand(level, boss);
        for (const [k, v] of Object.entries(stats) as [keyof typeof stats, number][]) {
          expect(v, `${k} at level ${level}`).toBeGreaterThanOrEqual(band[k].min);
          expect(v, `${k} at level ${level}`).toBeLessThanOrEqual(band[k].max);
        }
      }
    });
  });

  describe('loot budget per chapter for a party of 2', () => {
    it('reports too much gold', () => {
      const c = campaign((c) => (c.chapters[0]!.lootBudget.gold = 21));
      expect(validateCampaign(c)).toEqual([
        { kind: 'loot-over-budget', path: 'chapters.0.lootBudget.gold', value: 21, max: 20 },
      ]);
    });

    it('reports too many items', () => {
      const c = campaign((c) => (c.chapters[0]!.lootBudget.itemIds = Array(5).fill('potion')));
      expect(validateCampaign(c)).toEqual([
        { kind: 'loot-over-budget', path: 'chapters.0.lootBudget.itemIds', value: 5, max: 4 },
      ]);
    });

    it('reports more than one magic item per hero', () => {
      const c = campaign((c) => {
        c.items.push(magicItem('coin'), magicItem('cloak'), magicItem('boots'));
        c.chapters[0]!.lootBudget.itemIds = ['coin', 'cloak', 'boots'];
      });
      expect(validateCampaign(c)).toEqual([
        { kind: 'loot-over-budget', path: 'chapters.0.lootBudget.itemIds:magic', value: 3, max: 2 },
      ]);
    });
  });

  describe('player-facing reading level', () => {
    // Grade ≈ 4.8: over 6–8's 2.5, under 11–12's 6.5. Every public string gets it, so the passage scores it too.
    const sentence = 'The old forest hides many secrets from the people who walk there.';
    const toHard = (node: unknown, inPublic: boolean): unknown => {
      if (typeof node === 'string') return inPublic ? sentence : node;
      if (Array.isArray(node)) return node.map((n) => toHard(n, inPublic));
      if (node !== null && typeof node === 'object')
        return Object.fromEntries(
          Object.entries(node).map(([k, v]) => [k, toHard(v, inPublic || k === 'public')]),
        );
      return node;
    };
    const hard = (c: Draft) => Object.assign(c, toHard(c, false));

    it("reports player-facing text over the youngest age group's grade", () => {
      expect(validateCampaign(campaign(hard))).toEqual([
        {
          kind: 'reading-level',
          path: 'public',
          grade: expect.closeTo(4.8, 1) as number,
          max: 2.5,
        },
      ]);
    });

    it('uses the age group of ageRange.min', () => {
      const older = campaign((c) => {
        hard(c);
        c.meta.ageRange = { min: 11, max: 12 };
      });
      expect(validateCampaign(older)).toEqual([]);
    });

    it('ignores dmOnly text', () => {
      const c = campaign(
        (c) =>
          (c.world.dmOnly.bigSecret =
            'Unquestionably, the extraordinarily mischievous administrator orchestrated everything.'),
      );
      expect(validateCampaign(c)).toEqual([]);
    });
  });

  describe('size cap per length', () => {
    const long = (c: Draft) => (c.world.dmOnly.bigSecret = 'The king ate it. '.repeat(800));

    it('reports a one-shot over 3K tokens', () => {
      const c = campaign(long);
      expect(validateCampaign(c)).toEqual([
        { kind: 'size-cap', path: '', tokens: estimateTokens(c), max: SIZE_CAPS['one-shot'] },
      ]);
      expect(estimateTokens(c)).toBeGreaterThan(3000);
    });

    it('allows the same text in a full campaign', () => {
      const c = campaign((c) => {
        long(c);
        c.meta.length = 'full';
      });
      expect(validateCampaign(c)).toEqual([]);
    });
  });
});
