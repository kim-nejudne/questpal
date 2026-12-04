// A minimal valid one-shot for tests: it parses and passes validate-campaign with no issues.
import { ARCHETYPES } from './archetypes.js';
import type { ArchetypeId } from './campaign.js';

const pub = (description: string) => ({ public: { description } });

const archetype = (id: ArchetypeId, themedName: string) => ({
  archetype: id,
  themedName,
  ...pub(`${themedName} hero`),
  stats: ARCHETYPES[id].stats,
  hp: ARCHETYPES[id].hp,
  defense: ARCHETYPES[id].defense,
  moves: ARCHETYPES[id].moves.map((m, i) => ({
    id: `${id}-move-${i}`,
    name: `Move ${i}`,
    usage: m.usage,
    effect: m.effect,
    ...pub('A move'),
  })),
  startingGear: ['potion'],
  startingGold: 5,
});

export function minimalOneShot() {
  return {
    meta: {
      id: 'test-oneshot',
      version: 1,
      title: 'The Lost Cheese',
      themeId: 'fantasy',
      ageRange: { min: 7, max: 11 },
      length: 'one-shot',
      tone: 'silly',
      partyBaseline: 2,
      source: 'library',
      approval: null,
      rulesVariant: 'core-v1',
      summary: { public: 'Find the cheese before the goblins eat it.' },
    },
    archetypes: [
      archetype('protector', 'Knight'),
      archetype('sharpshooter', 'Ranger'),
      archetype('trickster', 'Rogue'),
      archetype('brain', 'Wizard'),
    ],
    world: {
      name: 'Crumbly Vale',
      ...pub('A green valley.'),
      dmOnly: { bigSecret: 'The king ate it.' },
    },
    locations: [
      {
        id: 'village',
        name: 'Village',
        chapterId: 'ch1',
        connections: [],
        ...pub('Little houses.'),
        dmOnly: { notes: 'The baker knows.' },
      },
    ],
    chapters: [
      {
        id: 'ch1',
        number: 1,
        title: 'Cheese Chase',
        public: { goalHint: 'Find the cheese.' },
        lootBudget: { gold: 10, itemIds: ['potion'] },
        dmOnly: {
          goal: 'Reach the cave.',
          opening: 'The bell rings.',
          scenes: [
            {
              id: 's1',
              kind: 'fight',
              description: 'Goblins!',
              solutions: ['Fight', 'Bribe with crumbs'],
              encounterId: 'e1',
              check: { stat: 'quick', difficulty: 'normal' },
            },
          ],
          chapterEnd: 'The cheese is found.',
        },
      },
    ],
    npcs: [
      {
        id: 'baker',
        name: 'Baker Bun',
        friendly: true,
        public: { short: 'A floury baker.' },
        dmOnly: {
          role: 'Quest giver',
          personality: 'Jolly',
          voice: 'Booming',
          secrets: 'Saw the king.',
        },
      },
    ],
    monsters: [
      {
        id: 'goblin',
        name: 'Goblin',
        hp: 4,
        defense: 10,
        hit: 2,
        damage: 2,
        special: { text: 'Runs when alone.', mechanic: { type: 'fleeWhenLast' } },
        behavior: { fleesAtHp: 1 },
        ...pub('A small green grump.'),
      },
    ],
    encounters: [
      {
        id: 'e1',
        chapterId: 'ch1',
        monsters: [{ monsterId: 'goblin', count: 2 }],
        difficulty: 'normal',
        alternativeSolutions: ['Bribe'],
      },
    ],
    items: [
      {
        id: 'potion',
        name: 'Healing potion',
        kind: 'potion',
        price: 5,
        effect: { type: 'heal', amount: 'd6' },
        ...pub('Tastes like berries.'),
        dmOnly: { whereFound: 'Shop' },
      },
    ],
    shop: { itemIds: ['potion'] },
    clues: [
      {
        id: 'c1',
        chapterId: 'ch1',
        public: { text: 'Crumbs!' },
        dmOnly: { meaning: 'The king passed by.' },
      },
    ],
    ending: { dmOnly: { ending: 'A cheese feast.', sequelHooks: ['Where did the crackers go?'] } },
  };
}
