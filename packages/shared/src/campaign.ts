// Campaign format, spec §5.2. Referential integrity, archetype stats, monster bands, loot,
// reading level and size live in validate-campaign (spec §5.2 "Validation beyond Zod").
// Every object is strict, so a misspelt `public`/`dmOnly` key is an error, not silently dropped (DECISIONS 27).
import { z } from 'zod';

const Id = z.string().min(1);
const Text = z.string().min(1);
const Count = z.int().min(0);

export const Stat = z.enum(['strong', 'quick', 'clever']);
export type Stat = z.infer<typeof Stat>;

export const ArchetypeId = z.enum(['protector', 'sharpshooter', 'trickster', 'brain']);
export type ArchetypeId = z.infer<typeof ArchetypeId>;

export const TypedEffect = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('heal'),
    amount: z.union([z.int().min(1), z.literal('d6'), z.literal('full')]),
  }),
  z.strictObject({
    type: z.literal('extraDamageDice'),
    dice: z.int().min(1),
    when: z.literal('unseen').optional(),
  }),
  z.strictObject({ type: z.literal('damageBonus'), amount: z.int().min(1) }),
  z.strictObject({ type: z.literal('autoMiss') }),
  z.strictObject({ type: z.literal('reroll'), per: z.enum(['session', 'rest']) }),
  z.strictObject({
    type: z.literal('advantageOn'),
    on: z.enum([...Stat.options, 'sneak', 'locks', 'dodge']),
  }),
  z.strictObject({ type: z.literal('aoeDamage'), targets: z.int().min(1), dice: z.literal('d6') }),
  z.strictObject({
    type: z.literal('petAssist'),
    options: z.tuple([z.literal('advantage'), z.literal('d6damage')]),
  }),
  z.strictObject({ type: z.literal('rangedAttack'), stat: Stat, dice: z.literal('d6').optional() }),
  z.strictObject({ type: z.literal('flavor'), text: Text }),
]);
export type TypedEffect = z.infer<typeof TypedEffect>;

export const TypedMechanic = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hazardSave'),
    stat: Stat,
    target: z.int().min(1),
    damage: z.int().min(1),
  }),
  z.strictObject({ type: z.literal('rebuild'), turns: z.int().min(1), preventedBy: Text }),
  z.strictObject({ type: z.literal('illusionCopy'), perRound: z.literal(1), copyHp: z.literal(1) }),
  z.strictObject({ type: z.literal('fleeWhenLast') }),
  z.strictObject({ type: z.literal('fleeFrom'), trigger: z.enum(['light', 'noise']) }),
  z.strictObject({ type: z.literal('advantageToDodge') }),
  z.strictObject({ type: z.literal('pacifiedBy'), item: Text }),
]);
export type TypedMechanic = z.infer<typeof TypedMechanic>;

const Move = z.strictObject({
  id: Id,
  name: Text,
  usage: z.enum(['any', 'per-rest', 'per-fight']),
  effect: TypedEffect,
  public: z.strictObject({ description: Text }),
});

const CampaignArchetype = z.strictObject({
  archetype: ArchetypeId,
  themedName: Text,
  public: z.strictObject({ description: Text }),
  stats: z.strictObject({ strong: z.int(), quick: z.int(), clever: z.int() }),
  hp: z.int().min(1),
  defense: z.int().min(1),
  moves: z.array(Move).min(1),
  startingGear: z.array(Id),
  startingGold: Count,
});

const Scene = z.strictObject({
  id: Id,
  kind: z.enum(['social', 'puzzle', 'fight', 'reveal', 'travel']),
  description: Text,
  solutions: z.array(Text),
  encounterId: Id.optional(),
  clueId: Id.optional(),
  // Same scale as the request_check tool (spec §7.5); the age group sets the numbers (DECISIONS 27).
  check: z.strictObject({ stat: Stat, difficulty: z.enum(['easy', 'normal', 'hard']) }).optional(),
});

export const Campaign = z.strictObject({
  meta: z.strictObject({
    id: Id,
    version: z.int().min(1),
    title: Text,
    themeId: Id,
    ageRange: z
      .strictObject({ min: z.int().min(6).max(12), max: z.int().min(6).max(12) })
      .refine((r) => r.min <= r.max, 'ageRange.min must not exceed ageRange.max'),
    length: z.enum(['one-shot', 'short', 'full']),
    tone: z.enum(['silly', 'adventurous', 'mysterious']),
    partyBaseline: z.literal(2),
    source: z.enum(['library', 'generated']),
    approval: z.strictObject({ approvedBy: Text, approvedAt: z.iso.datetime() }).nullable(),
    rulesVariant: z.literal('core-v1'),
    summary: z.strictObject({ public: Text }),
  }),
  archetypes: z
    .array(CampaignArchetype)
    .length(4)
    .refine(
      (list) => new Set(list.map((a) => a.archetype)).size === list.length,
      'archetypes must hold each archetype exactly once',
    ),
  world: z.strictObject({
    name: Text,
    public: z.strictObject({ description: Text }),
    dmOnly: z.strictObject({ bigSecret: Text }),
  }),
  locations: z
    .array(
      z.strictObject({
        id: Id,
        name: Text,
        chapterId: Id,
        connections: z.array(Id),
        public: z.strictObject({ description: Text }),
        dmOnly: z.strictObject({ notes: Text }),
      }),
    )
    .min(1),
  chapters: z
    .array(
      z.strictObject({
        id: Id,
        number: z.int().min(1),
        title: Text,
        public: z.strictObject({ goalHint: Text }),
        lootBudget: z.strictObject({ gold: Count, itemIds: z.array(Id) }),
        dmOnly: z.strictObject({
          goal: Text,
          opening: Text,
          scenes: z.array(Scene).min(1),
          chapterEnd: Text,
        }),
      }),
    )
    .min(1),
  npcs: z.array(
    z.strictObject({
      id: Id,
      name: Text,
      friendly: z.boolean(),
      public: z.strictObject({ short: Text }),
      // SPEC-QUESTION: §5.2 leaves the field types open; all four are prose (DECISIONS 27).
      dmOnly: z.strictObject({ role: Text, personality: Text, voice: Text, secrets: Text }),
    }),
  ),
  monsters: z.array(
    z.strictObject({
      id: Id,
      name: Text,
      hp: z.int().min(1),
      defense: z.int().min(1),
      hit: z.int(), // attack bonus on the d20
      // SPEC-QUESTION: §5.2 leaves the type open; a fixed number, like hazardSave.damage (DECISIONS 27).
      damage: z.int().min(1),
      special: z.strictObject({ text: Text, mechanic: TypedMechanic.optional() }),
      behavior: z.strictObject({
        fleesAtHp: Count.optional(),
        surrendersAtHp: Count.optional(),
        invulnerable: z.boolean().optional(),
      }),
      public: z.strictObject({ description: Text }),
    }),
  ),
  encounters: z.array(
    z.strictObject({
      id: Id,
      chapterId: Id,
      monsters: z.array(z.strictObject({ monsterId: Id, count: z.int().min(1) })).min(1),
      difficulty: z.enum(['normal', 'boss']),
      alternativeSolutions: z.array(Text),
    }),
  ),
  items: z.array(
    z.strictObject({
      id: Id,
      name: Text,
      kind: z.enum(['potion', 'gear', 'weapon', 'magic']),
      price: Count.optional(),
      effect: TypedEffect,
      public: z.strictObject({ description: Text }),
      dmOnly: z.strictObject({ whereFound: Text }),
    }),
  ),
  shop: z.strictObject({ itemIds: z.array(Id) }),
  clues: z.array(
    z.strictObject({
      id: Id,
      chapterId: Id,
      public: z.strictObject({ text: Text }),
      dmOnly: z.strictObject({ meaning: Text }),
    }),
  ),
  ending: z.strictObject({ dmOnly: z.strictObject({ ending: Text, sequelHooks: z.array(Text) }) }),
});
export type Campaign = z.infer<typeof Campaign>;
