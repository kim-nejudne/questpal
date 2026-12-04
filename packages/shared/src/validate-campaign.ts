// Campaign checks Zod cannot express, spec §5.2 "Validation beyond Zod" and §7.7 L4–L5:
// references, the location graph, archetypes, monster bands, loot, reading level and size.
// The Monte Carlo win rates live with the rules engine. Numbers here: DECISIONS 30.
import { AGE_GROUPS } from './age-groups.js';
import { ARCHETYPES } from './archetypes.js';
import type { Campaign, TypedEffect } from './campaign.js';
import { readability } from './readability.js';

type MonsterStat = 'hp' | 'defense' | 'hit' | 'damage';
type Range = { min: number; max: number };

// Paths are dotted, like Zod issue paths (`chapters.0.lootBudget.gold`).
export type CampaignIssue =
  | { kind: 'dangling-id'; path: string; id: string }
  | { kind: 'duplicate-id'; path: string; id: string }
  | { kind: 'disconnected-location'; path: string; id: string }
  | { kind: 'archetype-mismatch'; path: string; field: 'stats' | 'hp' | 'defense' | 'moves' }
  | ({
      kind: 'monster-out-of-band';
      path: string;
      level: number;
      boss: boolean;
      value: number;
    } & Range)
  | { kind: 'loot-over-budget'; path: string; value: number; max: number }
  | { kind: 'reading-level'; path: string; grade: number; max: number }
  | { kind: 'size-cap'; path: ''; tokens: number; max: number };

export const SIZE_CAPS: Record<Campaign['meta']['length'], number> = {
  'one-shot': 3000,
  short: 6000,
  full: 10000,
};

// SPEC-QUESTION: §5.2 says "loot within budget" without numbers (DECISIONS 30).
// Per hero per chapter, times `partyBaseline`. Binder: "some gold, a potion, and roughly one
// magic item per chapter for each hero".
export const LOOT_PER_HERO = { gold: 10, items: 2, magicItems: 1 };

// SPEC-QUESTION: §5.2 names bands without numbers (DECISIONS 30).
// Stat bands for a monster met in chapter N (hero level N). Calibrated so Dragonfall Keep's
// Binder numbers fit; bosses get a higher ceiling. The balance auto-tune moves numbers inside these.
export function monsterBand(level: number, boss: boolean): Record<MonsterStat, Range> {
  const b = boss ? 1 : 0;
  return {
    hp: { min: 1, max: boss ? 10 + 4 * level : 6 + 2 * level },
    defense: { min: 8, max: 11 + level + b },
    hit: { min: 0, max: 1 + level + b },
    damage: { min: 1, max: 1 + level + b },
  };
}

// SPEC-QUESTION: §5.1 caps tokens but not how to count them offline (DECISIONS 30).
// shortcut: ~4 characters per token over compact JSON; use the token-counting API from the
// generation pipeline if a campaign lands near its cap.
export const estimateTokens = (c: Campaign) => Math.ceil(JSON.stringify(c).length / 4);

export function validateCampaign(c: Campaign): CampaignIssue[] {
  return [
    ...references(c),
    ...locationGraph(c),
    ...archetypes(c),
    ...monsterBands(c),
    ...loot(c),
    ...readingLevel(c),
    ...size(c),
  ];
}

const COLLECTIONS = [
  'locations',
  'chapters',
  'npcs',
  'monsters',
  'encounters',
  'items',
  'clues',
] as const;
type Collection = (typeof COLLECTIONS)[number];

function references(c: Campaign): CampaignIssue[] {
  const issues: CampaignIssue[] = [];
  const ids = {} as Record<Collection, Set<string>>;
  for (const key of COLLECTIONS) {
    ids[key] = new Set();
    c[key].forEach(({ id }, i) => {
      if (ids[key].has(id)) issues.push({ kind: 'duplicate-id', path: `${key}.${i}.id`, id });
      ids[key].add(id);
    });
  }
  const ref = (target: Collection, path: string, id: string) => {
    if (!ids[target].has(id)) issues.push({ kind: 'dangling-id', path, id });
  };
  c.archetypes.forEach((a, i) =>
    a.startingGear.forEach((id, j) => ref('items', `archetypes.${i}.startingGear.${j}`, id)),
  );
  c.locations.forEach((l, i) => {
    ref('chapters', `locations.${i}.chapterId`, l.chapterId);
    l.connections.forEach((id, j) => ref('locations', `locations.${i}.connections.${j}`, id));
  });
  c.chapters.forEach((ch, i) => {
    ch.lootBudget.itemIds.forEach((id, j) =>
      ref('items', `chapters.${i}.lootBudget.itemIds.${j}`, id),
    );
    ch.dmOnly.scenes.forEach((s, j) => {
      const at = `chapters.${i}.dmOnly.scenes.${j}`;
      if (s.encounterId !== undefined) ref('encounters', `${at}.encounterId`, s.encounterId);
      if (s.clueId !== undefined) ref('clues', `${at}.clueId`, s.clueId);
    });
  });
  c.encounters.forEach((e, i) => {
    ref('chapters', `encounters.${i}.chapterId`, e.chapterId);
    e.monsters.forEach((m, j) =>
      ref('monsters', `encounters.${i}.monsters.${j}.monsterId`, m.monsterId),
    );
  });
  c.shop.itemIds.forEach((id, j) => ref('items', `shop.itemIds.${j}`, id));
  c.clues.forEach((cl, i) => ref('chapters', `clues.${i}.chapterId`, cl.chapterId));
  return issues;
}

// Connections count both ways; every location must be reachable from the first.
function locationGraph(c: Campaign): CampaignIssue[] {
  const neighbours = new Map(c.locations.map((l) => [l.id, new Set<string>()]));
  for (const l of c.locations)
    for (const to of l.connections) {
      if (!neighbours.has(to)) continue; // dangling, reported by references()
      neighbours.get(l.id)!.add(to);
      neighbours.get(to)!.add(l.id);
    }
  const seen = new Set([c.locations[0]!.id]);
  const queue = [c.locations[0]!.id];
  for (let id = queue.shift(); id !== undefined; id = queue.shift())
    for (const next of neighbours.get(id)!) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  return c.locations.flatMap((l, i) =>
    seen.has(l.id)
      ? []
      : [{ kind: 'disconnected-location' as const, path: `locations.${i}`, id: l.id }],
  );
}

// A move's mechanics: its usage and effect, keys sorted, ignoring flavor wording.
const moveKey = (m: { usage: string; effect: TypedEffect }) =>
  JSON.stringify([
    m.usage,
    Object.entries(m.effect)
      .filter(([k]) => k !== 'text')
      .sort(([a], [b]) => a.localeCompare(b)),
  ]);

function archetypes(c: Campaign): CampaignIssue[] {
  return c.archetypes.flatMap((a, i) => {
    const spec = ARCHETYPES[a.archetype];
    const path = `archetypes.${i}`;
    const issues: CampaignIssue[] = [];
    const mismatch = (field: 'stats' | 'hp' | 'defense' | 'moves') =>
      issues.push({ kind: 'archetype-mismatch', path: `${path}.${field}`, field });
    if (
      a.stats.strong !== spec.stats.strong ||
      a.stats.quick !== spec.stats.quick ||
      a.stats.clever !== spec.stats.clever
    )
      mismatch('stats');
    if (a.hp !== spec.hp) mismatch('hp');
    if (a.defense !== spec.defense) mismatch('defense');
    const want = spec.moves.map(moveKey).sort();
    const got = a.moves.map(moveKey).sort();
    if (want.join('\n') !== got.join('\n')) mismatch('moves');
    return issues;
  });
}

function monsterBands(c: Campaign): CampaignIssue[] {
  const levelOf = new Map(c.chapters.map((ch) => [ch.id, ch.number]));
  const indexOf = new Map(c.monsters.map((m, i) => [m.id, i]));
  // monster index → chapter level → met in a boss encounter there
  const met = new Map<number, Map<number, boolean>>();
  for (const e of c.encounters) {
    const level = levelOf.get(e.chapterId);
    if (level === undefined) continue;
    for (const { monsterId } of e.monsters) {
      const i = indexOf.get(monsterId);
      if (i === undefined) continue;
      const levels = met.get(i) ?? new Map<number, boolean>();
      levels.set(level, (levels.get(level) ?? false) || e.difficulty === 'boss');
      met.set(i, levels);
    }
  }
  const issues: CampaignIssue[] = [];
  for (const [i, levels] of met) {
    const m = c.monsters[i]!;
    for (const [level, boss] of levels) {
      const band = monsterBand(level, boss);
      // An invulnerable monster (Ember) is never hit, so only its damage matters.
      const fields: MonsterStat[] = m.behavior.invulnerable
        ? ['damage']
        : ['hp', 'defense', 'hit', 'damage'];
      for (const field of fields) {
        const value = m[field];
        const { min, max } = band[field];
        if (value < min || value > max)
          issues.push({
            kind: 'monster-out-of-band',
            path: `monsters.${i}.${field}`,
            level,
            boss,
            value,
            min,
            max,
          });
      }
    }
  }
  return issues;
}

function loot(c: Campaign): CampaignIssue[] {
  const party = c.meta.partyBaseline;
  const magic = new Set(c.items.filter((it) => it.kind === 'magic').map((it) => it.id));
  return c.chapters.flatMap((ch, i) => {
    const path = `chapters.${i}.lootBudget`;
    const { gold, itemIds } = ch.lootBudget;
    const checks: [string, number, number][] = [
      [`${path}.gold`, gold, LOOT_PER_HERO.gold * party],
      [`${path}.itemIds`, itemIds.length, LOOT_PER_HERO.items * party],
      [
        `${path}.itemIds:magic`,
        itemIds.filter((id) => magic.has(id)).length,
        LOOT_PER_HERO.magicItems * party,
      ],
    ];
    return checks
      .filter(([, value, max]) => value > max)
      .map(([p, value, max]) => ({ kind: 'loot-over-budget' as const, path: p, value, max }));
  });
}

// Every string under a `public` key, as sentences (a bare label like "Knight hero" gets a full stop).
function publicText(node: unknown, inPublic: boolean, out: string[]): string[] {
  if (typeof node === 'string') {
    if (inPublic) out.push(/[.!?]["')\]]*\s*$/.test(node) ? node : `${node}.`);
  } else if (Array.isArray(node)) node.forEach((n) => publicText(n, inPublic, out));
  else if (node !== null && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) publicText(v, inPublic || k === 'public', out);
  return out;
}

// SPEC-QUESTION: §5.2 says "player-facing reading level" without the group or the unit (DECISIONS 30).
// Graded as one passage (FK is noise on two-word labels) against the youngest age the
// campaign targets (spec §2.2).
function readingLevel(c: Campaign): CampaignIssue[] {
  const youngest = c.meta.ageRange.min;
  const group = Object.values(AGE_GROUPS).find(
    (g) => g.minAge <= youngest && youngest <= g.maxAge,
  )!;
  const { grade } = readability(publicText(c, false, []).join(' '));
  return grade > group.fkGradeMax
    ? [
        {
          kind: 'reading-level',
          path: 'public',
          grade: Math.round(grade * 10) / 10,
          max: group.fkGradeMax,
        },
      ]
    : [];
}

function size(c: Campaign): CampaignIssue[] {
  const tokens = estimateTokens(c);
  const max = SIZE_CAPS[c.meta.length];
  return tokens > max ? [{ kind: 'size-cap', path: '', tokens, max }] : [];
}
