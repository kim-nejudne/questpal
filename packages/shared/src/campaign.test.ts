import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ARCHETYPES } from './archetypes.js';
import { minimalOneShot } from './one-shot.fixture.js';
import { Campaign, TypedEffect, TypedMechanic } from './campaign.js';

// A fresh one-shot with the value at a dotted path replaced, or deleted when `value` is undefined.
function edited(path: string, value: unknown): unknown {
  const root: Record<string, unknown> = minimalOneShot();
  const keys = path.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce((node, key) => node[key] as Record<string, unknown>, root);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return root;
}

describe('Campaign', () => {
  it('parses a minimal valid one-shot', () => {
    expect(Campaign.safeParse(minimalOneShot()).success).toBe(true);
  });

  it('accepts an approval record', () => {
    const c = minimalOneShot();
    const approved = {
      ...c,
      meta: { ...c.meta, approval: { approvedBy: 'kim', approvedAt: '2026-12-05T10:00:00Z' } },
    };
    expect(Campaign.safeParse(approved).success).toBe(true);
  });

  it.each([
    ['meta.length', 'epic'],
    ['meta.tone', 'grim'],
    ['meta.rulesVariant', 'core-v2'],
    ['meta.partyBaseline', 3],
    ['archetypes.0.archetype', 'paladin'],
    ['archetypes.0.moves.0.usage', 'per-day'],
    ['chapters.0.dmOnly.scenes.0.kind', 'dance'],
    ['chapters.0.dmOnly.scenes.0.check.stat', 'wisdom'],
    ['encounters.0.difficulty', 'hard'],
    ['items.0.kind', 'food'],
    ['items.0.effect', { type: 'teleport' }],
    ['monsters.0.special.mechanic', { type: 'explode' }],
  ])('rejects a wrong enum: %s', (path, value) => {
    expect(Campaign.safeParse(edited(path, value)).success).toBe(false);
  });

  it.each([
    'meta.summary.public',
    'archetypes.0.public',
    'world.public',
    'world.dmOnly',
    'locations.0.public',
    'locations.0.dmOnly',
    'chapters.0.public',
    'chapters.0.dmOnly',
    'npcs.0.public',
    'npcs.0.dmOnly',
    'monsters.0.public',
    'items.0.public',
    'items.0.dmOnly',
    'clues.0.public',
    'clues.0.dmOnly',
    'ending.dmOnly',
  ])('rejects a missing split: %s', (path) => {
    expect(Campaign.safeParse(edited(path, undefined)).success).toBe(false);
  });

  it('rejects a secret put on the public side under a misspelt key', () => {
    expect(Campaign.safeParse(edited('world.public.bigSecret', 'The king ate it.')).success).toBe(
      false,
    );
  });

  it('rejects anything but exactly one of each archetype', () => {
    const c = minimalOneShot();
    expect(Campaign.safeParse({ ...c, archetypes: c.archetypes.slice(0, 3) }).success).toBe(false);
    const twin = [...c.archetypes.slice(0, 3), c.archetypes[0]];
    expect(Campaign.safeParse({ ...c, archetypes: twin }).success).toBe(false);
  });

  it('rejects an age range outside 6-12 or upside down', () => {
    expect(Campaign.safeParse(edited('meta.ageRange', { min: 4, max: 8 })).success).toBe(false);
    expect(Campaign.safeParse(edited('meta.ageRange', { min: 10, max: 7 })).success).toBe(false);
  });
});

describe('TypedEffect', () => {
  it.each([
    { type: 'heal', amount: 3 },
    { type: 'heal', amount: 'd6' },
    { type: 'heal', amount: 'full' },
    { type: 'extraDamageDice', dice: 1 },
    { type: 'extraDamageDice', dice: 1, when: 'unseen' },
    { type: 'damageBonus', amount: 1 },
    { type: 'autoMiss' },
    { type: 'reroll', per: 'session' },
    { type: 'reroll', per: 'rest' },
    { type: 'advantageOn', on: 'strong' },
    { type: 'advantageOn', on: 'sneak' },
    { type: 'advantageOn', on: 'locks' },
    { type: 'advantageOn', on: 'dodge' },
    { type: 'aoeDamage', targets: 3, dice: 'd6' },
    { type: 'petAssist', options: ['advantage', 'd6damage'] },
    { type: 'rangedAttack', stat: 'quick' },
    { type: 'rangedAttack', stat: 'clever', dice: 'd6' },
    { type: 'flavor', text: 'Sparkles' },
  ])('parses $type', (effect) => {
    expect(TypedEffect.parse(effect)).toEqual(effect);
  });

  it.each([
    { type: 'heal', amount: 'd8' },
    { type: 'reroll', per: 'day' },
    { type: 'advantageOn', on: 'charm' },
    { type: 'aoeDamage', targets: 3, dice: 'd8' },
    { type: 'rangedAttack', stat: 'wisdom' },
    { type: 'autoMiss', extra: true },
  ])('rejects $type with a wrong value', (effect) => {
    expect(TypedEffect.safeParse(effect).success).toBe(false);
  });
});

describe('TypedMechanic', () => {
  it.each([
    { type: 'hazardSave', stat: 'quick', target: 12, damage: 3 },
    { type: 'rebuild', turns: 2, preventedBy: 'Grab the skull' },
    { type: 'illusionCopy', perRound: 1, copyHp: 1 },
    { type: 'fleeWhenLast' },
    { type: 'fleeFrom', trigger: 'light' },
    { type: 'fleeFrom', trigger: 'noise' },
    { type: 'advantageToDodge' },
    { type: 'pacifiedBy', item: 'cheese' },
  ])('parses $type', (mechanic) => {
    expect(TypedMechanic.parse(mechanic)).toEqual(mechanic);
  });

  it.each([
    { type: 'fleeFrom', trigger: 'water' },
    { type: 'illusionCopy', perRound: 2, copyHp: 1 },
    { type: 'hazardSave', stat: 'luck', target: 12, damage: 3 },
  ])('rejects $type with a wrong value', (mechanic) => {
    expect(TypedMechanic.safeParse(mechanic).success).toBe(false);
  });
});

describe('ARCHETYPES', () => {
  it('holds §5.1 move mechanics that are valid TypedEffects', () => {
    for (const spec of Object.values(ARCHETYPES)) {
      for (const move of spec.moves) expect(TypedEffect.safeParse(move.effect).success).toBe(true);
    }
  });

  it.each([
    ['protector', [3, 1, 0], 12, 13, ['per-rest extraDamageDice', 'per-fight autoMiss']],
    ['sharpshooter', [0, 3, 1], 10, 13, ['any rangedAttack', 'per-rest petAssist']],
    ['trickster', [0, 2, 2], 9, 12, ['any advantageOn', 'per-rest extraDamageDice']],
    ['brain', [0, 1, 3], 8, 11, ['any rangedAttack', 'per-rest aoeDamage', 'any flavor']],
  ] as const)(
    'holds the §5.1 numbers for %s',
    (id, [strong, quick, clever], hp, defense, moves) => {
      const a = ARCHETYPES[id];
      expect(a.stats).toEqual({ strong, quick, clever });
      expect([a.hp, a.defense]).toEqual([hp, defense]);
      expect(a.moves.map((m) => `${m.usage} ${m.effect.type}`)).toEqual(moves);
    },
  );
});

describe('z.toJSONSchema(Campaign)', () => {
  // A node with no type, const, enum, union or $ref accepts any value.
  function untypedPaths(node: unknown, path = '#'): string[] {
    if (node === true) return [path];
    if (typeof node !== 'object' || node === null) return [];
    const n = node as Record<string, unknown>;
    const typed = ['type', 'const', 'enum', 'anyOf', 'oneOf', 'allOf', '$ref'].some((k) => k in n);
    const found = typed ? [] : [path];
    for (const key of ['properties', '$defs']) {
      for (const [k, v] of Object.entries((n[key] as Record<string, unknown>) ?? {}))
        found.push(...untypedPaths(v, `${path}/${key}/${k}`));
    }
    for (const key of ['items', 'additionalProperties'])
      if (key in n) found.push(...untypedPaths(n[key], `${path}/${key}`));
    for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
      ((n[key] as unknown[]) ?? []).forEach((v, i) =>
        found.push(...untypedPaths(v, `${path}/${key}/${i}`)),
      );
    }
    return found;
  }

  it('has no node that accepts any value', () => {
    const schema = z.toJSONSchema(Campaign);
    expect(untypedPaths(schema)).toEqual([]);
    expect(JSON.stringify(schema)).not.toMatch(/"additionalProperties":\s*true/);
  });
});
