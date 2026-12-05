// Balance simulation and auto-tune (spec §7.7 L5–L6): seeded fights through apply() with a simple
// party policy, and code-only tuning of monster numbers inside their stat bands. Decisions: DECISIONS 67.
import {
  AGE_GROUPS,
  monsterBand,
  type AgeGroupId,
  type ArchetypeId,
  type Campaign,
  type Stat,
} from '@questpal/shared';
import { apply, type Command, type GameEvent } from './apply.js';
import { seededRng, type Rng } from './rng.js';
import { newGame, type GameState } from './state.js';

export const FIGHTS = 1_000;
export const ROUND_CAP = 30; // a fight still going after this many rounds counts as lost
// SPEC-QUESTION: §7.7's ceilings (95%, 85%) and an unbounded "lower allowed" are calibrated on
// Dragonfall Keep, whose armor, bats and Mudbelly win 95–100% under any policy (DECISIONS 67).
export const WIN_TARGETS = { normal: { min: 0.75, max: 1 }, boss: { min: 0.55, max: 0.97 } };
// A boss with alternativeSolutions may sit lower (§7.7), down to this floor.
export const BOSS_WITH_ALTERNATIVES_MIN = 0.05;

// Every pair of archetypes takes turns, so no single party shape sets the balance.
const ARCHETYPES: ArchetypeId[] = ['protector', 'sharpshooter', 'trickster', 'brain'];
const PARTIES: ArchetypeId[][] = ARCHETYPES.flatMap((a, i) =>
  ARCHETYPES.slice(i + 1).map((b) => [a, b]),
);

export type FightResult = { fights: number; wins: number; winRate: number; avgRounds: number };

export type EncounterBalance = FightResult & {
  encounterId: string;
  difficulty: 'normal' | 'boss';
  target: { min: number; max: number };
  ok: boolean;
  // Average rounds against each age group's fight length (spec §2.2); reported, not tuned.
  rounds: Record<AgeGroupId, { min: number; max: number; ok: boolean }>;
};

export type TuneChange = {
  monsterId: string;
  field: TunedStat;
  from: number;
  to: number;
};

type TunedStat = 'hp' | 'hit' | 'damage';
const TUNED: TunedStat[] = ['hp', 'hit', 'damage'];

const bestStat = (stats: Record<Stat, number>) =>
  (Object.keys(stats) as Stat[]).reduce((a, b) => (stats[b] > stats[a] ? b : a));

function step(s: GameState, cmd: Command, rng: Rng): { state: GameState; events: GameEvent[] } {
  const r = apply(s, cmd, rng);
  if ('rejected' in r) throw new Error(`simulation: ${cmd.type} rejected (${r.rejected})`);
  return r;
}

/** The party at the encounter's chapter (level N): one level-up per earlier chapter, +1 to the best stat. */
function partyAt(campaign: Campaign, chapterId: string, party: ArchetypeId[]) {
  const rng = seededRng(0); // chapter ends and level-ups roll nothing
  let s = newGame(campaign, {
    ageGroup: '9-10', // age changes check targets only, never a fight
    heroes: party.map((archetype, i) => ({ id: `h${i + 1}`, name: `Hero ${i + 1}`, archetype })),
  });
  while (s.chapterId !== chapterId) {
    s = step(s, { type: 'complete_chapter', chapterId: s.chapterId }, rng).state;
    for (const h of s.heroes)
      s = step(
        s,
        {
          type: 'choose_level_up',
          heroId: h.id,
          choice: { kind: 'stat', stat: bestStat(h.stats) },
        },
        rng,
      ).state;
  }
  return s;
}

/**
 * One fight under the simple policy: each hero attacks the weakest monster it can hurt with its best
 * stat; each monster attacks the weakest awake hero. No moves, potions or story tricks. A knocked-out
 * hero loses the fight: heroes never die, so "all heroes down" would almost never count.
 */
function fight(party: GameState, encounterId: string, rng: Rng) {
  const { campaign } = party;
  const hurtable = (monsterId: string) =>
    !campaign.monsters.find((m) => m.id === monsterId)!.behavior.invulnerable;
  let s = step(party, { type: 'start_combat', encounterId }, rng).state;
  for (;;) {
    const c = s.combat!;
    // Won when every monster the heroes can hurt is out (an invulnerable one is befriended in the story).
    if (!c.monsters.some((m) => m.status === 'active' && !m.copyOf && hurtable(m.monsterId)))
      return { won: true, rounds: c.round };
    if (c.round > ROUND_CAP) return { won: false, rounds: ROUND_CAP };
    const actor = c.order[c.turn]!;
    const hero = s.heroes.find((h) => h.id === actor);
    let events: GameEvent[];
    if (hero) {
      const rolled = step(s, { type: 'roll', heroId: hero.id }, rng);
      const rollId = rolled.state.combat!.attackRollId!;
      const target = c.monsters
        .filter((m) => m.status === 'active' && hurtable(m.monsterId))
        .reduce((a, b) => (b.hp < a.hp ? b : a));
      ({ state: s, events } = step(
        rolled.state,
        {
          type: 'resolve_attack',
          heroId: hero.id,
          targetId: target.id,
          stat: bestStat(hero.stats),
          rollId,
        },
        rng,
      ));
    } else {
      const awake = s.heroes.filter((h) => h.hp > 0);
      const target = awake.reduce((a, b) => (b.hp < a.hp ? b : a));
      ({ state: s, events } = step(
        s,
        { type: 'monster_attack', monsterId: actor, targetHeroId: target.id },
        rng,
      ));
    }
    if (events.some((e) => e.type === 'knocked_out'))
      return { won: false, rounds: s.combat!.round };
  }
}

/** `fights` seeded fights of one encounter, the party shape rotating through every archetype pair. */
export function simulateEncounter(
  campaign: Campaign,
  encounterId: string,
  opts: { fights?: number; seed?: number } = {},
): FightResult {
  const enc = campaign.encounters.find((e) => e.id === encounterId);
  if (!enc) throw new Error(`campaign has no encounter ${encounterId}`);
  const fights = opts.fights ?? FIGHTS;
  const size = campaign.meta.partyBaseline;
  const parties = PARTIES.map((pair) =>
    partyAt(
      campaign,
      enc.chapterId,
      Array.from({ length: size }, (_, k) => pair[k % 2]!),
    ),
  );
  const rng = seededRng(opts.seed ?? 1);
  let wins = 0;
  let rounds = 0;
  for (let i = 0; i < fights; i++) {
    const r = fight(parties[i % parties.length]!, encounterId, rng);
    if (r.won) wins++;
    rounds += r.rounds;
  }
  return { fights, wins, winRate: wins / fights, avgRounds: rounds / fights };
}

function targetFor(enc: Campaign['encounters'][number]) {
  const t = WIN_TARGETS[enc.difficulty];
  return enc.difficulty === 'boss' && enc.alternativeSolutions.length > 0
    ? { min: BOSS_WITH_ALTERNATIVES_MIN, max: t.max }
    : t;
}

function judge(enc: Campaign['encounters'][number], r: FightResult): EncounterBalance {
  const target = targetFor(enc);
  const rounds = Object.fromEntries(
    Object.entries(AGE_GROUPS).map(([id, g]) => [
      id,
      {
        ...g.fightRounds,
        ok: r.avgRounds >= g.fightRounds.min && r.avgRounds <= g.fightRounds.max,
      },
    ]),
  ) as EncounterBalance['rounds'];
  return {
    encounterId: enc.id,
    difficulty: enc.difficulty,
    ...r,
    target,
    ok: r.winRate >= target.min && r.winRate <= target.max,
    rounds,
  };
}

/** Every encounter's win rate and rounds against its targets. */
export function balanceReport(
  campaign: Campaign,
  opts: { fights?: number; seed?: number } = {},
): EncounterBalance[] {
  return campaign.encounters.map((e) => judge(e, simulateEncounter(campaign, e.id, opts)));
}

// The band a monster's tuned stats must stay in: the intersection over every chapter it is met in.
function bandOf(campaign: Campaign, monsterId: string) {
  const level = new Map(campaign.chapters.map((ch) => [ch.id, ch.number]));
  const band = {
    hp: { min: 1, max: Infinity },
    hit: { min: 0, max: Infinity },
    damage: { min: 1, max: Infinity },
  };
  for (const e of campaign.encounters) {
    if (!e.monsters.some((m) => m.monsterId === monsterId)) continue;
    const b = monsterBand(level.get(e.chapterId) ?? 1, e.difficulty === 'boss');
    for (const f of TUNED) {
      band[f].min = Math.max(band[f].min, b[f].min);
      band[f].max = Math.min(band[f].max, b[f].max);
    }
  }
  return band;
}

const withStat = (
  campaign: Campaign,
  monsterId: string,
  field: TunedStat,
  value: number,
): Campaign => ({
  ...campaign,
  monsters: campaign.monsters.map((m) => (m.id === monsterId ? { ...m, [field]: value } : m)),
});

/**
 * Code auto-tune (L6, $0): while an encounter misses its win-rate target, take the one-point step on
 * a monster's HP, hit or damage (inside its band) that lands closest to the target's middle. A
 * shared monster changes every encounter it is in, so each step re-checks those encounters.
 */
export function autoTune(
  campaign: Campaign,
  opts: { fights?: number; seed?: number; maxSteps?: number } = {},
): TuneResult {
  const steps = tuneSteps(campaign, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

export type TuneResult = {
  campaign: Campaign;
  report: EncounterBalance[];
  changes: TuneChange[];
  ok: boolean;
  /** Encounters inside their win-rate target before any change (§8's before). */
  inTargetBefore: number;
};

/**
 * `autoTune` as a generator that pauses after each encounter's simulation (~0.15 s at 1,000 fights),
 * so a caller can yield to its event loop between them. Same result as `autoTune`.
 */
export function* tuneSteps(
  campaign: Campaign,
  opts: { fights?: number; seed?: number; maxSteps?: number } = {},
): Generator<void, TuneResult, void> {
  const maxSteps = opts.maxSteps ?? 60;
  let current = campaign;
  const changes: TuneChange[] = [];
  let report: EncounterBalance[] = [];
  for (const e of current.encounters) {
    report.push(judge(e, simulateEncounter(current, e.id, opts)));
    yield;
  }
  const inTargetBefore = report.filter((r) => r.ok).length;
  const stuck = new Set<string>(); // no step left inside the bands: structural repair's job (L6 → Opus)
  for (let n = 0; n < maxSteps; n++) {
    const off = report.find((r) => !r.ok && !stuck.has(r.encounterId));
    if (!off) break;
    const enc = current.encounters.find((e) => e.id === off.encounterId)!;
    const dir = off.winRate < off.target.min ? -1 : 1; // too hard: weaker monsters
    const goal = (off.target.min + off.target.max) / 2;
    let best: { c: Campaign; change: TuneChange; dist: number } | null = null;
    for (const monsterId of new Set(enc.monsters.map((m) => m.monsterId))) {
      const m = current.monsters.find((x) => x.id === monsterId)!;
      if (m.behavior.invulnerable) continue; // never hit; its hazard is a mechanic, not these numbers
      const band = bandOf(current, monsterId);
      for (const field of TUNED) {
        const to = m[field] + dir;
        if (to < band[field].min || to > band[field].max) continue;
        const c = withStat(current, monsterId, field, to);
        const dist = Math.abs(simulateEncounter(c, enc.id, opts).winRate - goal);
        yield;
        if (!best || dist < best.dist)
          best = { c, change: { monsterId, field, from: m[field], to }, dist };
      }
    }
    if (!best) {
      stuck.add(enc.id);
      continue;
    }
    current = best.c;
    changes.push(best.change);
    const changed = best.change.monsterId;
    const next: EncounterBalance[] = [];
    for (const [i, r] of report.entries()) {
      const e = current.encounters[i]!;
      if (!e.monsters.some((m) => m.monsterId === changed)) next.push(r);
      else {
        next.push(judge(e, simulateEncounter(current, e.id, opts)));
        yield;
      }
    }
    report = next;
  }
  return { campaign: current, report, changes, ok: report.every((r) => r.ok), inTargetBefore };
}
