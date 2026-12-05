// The player projection (packages/shared/src/projection.ts) on real engine output: Dragonfall Keep
// played through every chapter with everything found, a fight in every encounter and DM free text
// on every command that takes it (spec §5.1, §10.3; DECISIONS 36).
import {
  EVENT_RULES,
  canSee,
  eventVisibility,
  monsterCondition,
  projectEvent,
  projectGame,
  type ProjectableState,
  type Visibility,
} from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { apply, type Command, type GameEvent } from './apply.js';
import { keep, twoHeroes } from './dragonfall.fixture.js';
import { seededRng } from './rng.js';
import type { GameState } from './state.js';

// Compile-time, both ways: `covered` fails if an engine event type has no rule;
// `noStale` fails if a rule names a type the engine no longer emits.
const covered: Record<GameEvent['type'], unknown> = EVENT_RULES;
const noStale: Record<keyof typeof EVENT_RULES, unknown> = {} as Record<GameEvent['type'], unknown>;
// Compile-time: the engine's state fits what the projection reads.
const fits = (s: GameState): ProjectableState => s;
void [covered, noStale, fits];

const VIEWERS: Visibility[] = ['public', 'hero:pip', 'hero:mira'];
const SECRET = 'XYZZY'; // marks DM free text the test sends; it must never reach a player

/** Every string under a `dmOnly` key, except IDs and enum values, which are public references. */
function dmOnlyStrings(node: unknown, inDm = false, key = ''): string[] {
  if (typeof node === 'string')
    return inDm && !['id', 'encounterId', 'clueId', 'stat', 'difficulty', 'kind'].includes(key)
      ? [node]
      : [];
  if (Array.isArray(node)) return node.flatMap((v) => dmOnlyStrings(v, inDm, key));
  if (node && typeof node === 'object')
    return Object.entries(node).flatMap(([k, v]) => dmOnlyStrings(v, inDm || k === 'dmOnly', k));
  return [];
}
// Monster rules text and the Binder's alternative solutions are DM notes too, outside `dmOnly`.
const forbidden = [
  ...dmOnlyStrings(keep),
  ...keep.monsters.map((m) => m.special.text),
  ...keep.encounters.flatMap((e) => e.alternativeSolutions),
  SECRET,
];

/** Plays every chapter: snapshots (state at each point, events per viewer) for the leak checks. */
function playthrough() {
  const rng = seededRng(11);
  let s = twoHeroes();
  const states: GameState[] = [s];
  const events: GameEvent[] = [];
  const run = (c: Command) => {
    const r = apply(s, c, rng);
    if ('rejected' in r) return r.rejected;
    s = r.state;
    states.push(s);
    events.push(...r.events);
    return null;
  };
  const chapters = [...keep.chapters].sort((a, b) => a.number - b.number);
  for (const ch of chapters) {
    run({ type: 'begin_round' });
    for (const l of keep.locations.filter((x) => x.chapterId === ch.id))
      run({ type: 'reveal', kind: 'location', id: l.id });
    for (const k of keep.clues.filter((x) => x.chapterId === ch.id))
      run({ type: 'reveal', kind: 'clue', id: k.id });
    for (const n of keep.npcs) run({ type: 'reveal', kind: 'npc', id: n.id });
    for (const i of ch.lootBudget.itemIds) run({ type: 'give_item', heroId: 'mira', itemId: i });
    run({ type: 'change_gold', heroId: 'pip', delta: 1, reason: `${SECRET} gold` });
    run({ type: 'request_check', heroIds: ['mira'], stat: 'quick', difficulty: 'normal', reason: `${SECRET} check` }); // prettier-ignore
    run({ type: 'roll', heroId: 'mira' });
    run({ type: 'resolve_check', heroId: 'mira', rollId: Object.keys(s.rolls).at(-1)! });
    run({ type: 'remember', kind: 'npc_fact', text: `${SECRET} note`, entityIds: ['ember'] });
    for (const e of keep.encounters.filter((x) => x.chapterId === ch.id)) {
      if (run({ type: 'start_combat', encounterId: e.id })) continue;
      run({ type: 'adjust_encounter', lever: 'miss', monsterId: s.combat!.monsters[0]!.id });
      for (let i = 0; i < 40 && s.combat!.monsters.some((m) => m.status === 'active'); i++) {
        const c = s.combat!;
        const id = c.order[c.turn]!;
        const target = c.monsters.find((m) => m.status === 'active')!;
        const failed = s.heroes.some((h) => h.id === id)
          ? run({ type: 'roll', heroId: id }) ??
            run({ type: 'resolve_attack', heroId: id, targetId: target.id, stat: 'strong', rollId: s.combat!.attackRollId! }) // prettier-ignore
          : run({ type: 'monster_attack', monsterId: id, targetHeroId: s.heroes.find((h) => h.hp > 0)!.id }); // prettier-ignore
        if (failed) run({ type: 'next_turn' });
        run({ type: 'apply_damage', targetId: 'pip', amount: 1, source: `${SECRET} trap` });
      }
      run({ type: 'end_combat', outcome: 'fled' });
    }
    run({ type: 'rest', kind: 'long' });
    run({ type: 'complete_chapter', chapterId: ch.id });
    run({ type: 'choose_level_up', heroId: 'pip', choice: { kind: 'stat', stat: 'strong' } });
  }
  return { states, events, final: s };
}

const { states, events, final } = playthrough();

describe('projectGame on Dragonfall Keep', () => {
  it('plays through every chapter, with fights, to the end', () => {
    expect(final.finished).toBe(true);
    const types = new Set(events.map((e) => e.type));
    for (const t of [
      'combat_started',
      'attack_resolved',
      'monster_hurt',
      'monster_attacked',
      'damaged',
      'remembered',
      'gold_changed',
      'check_requested',
      'level_up_chosen',
      'encounter_adjusted',
    ])
      // prettier-ignore
      expect(types).toContain(t);
    for (const ch of keep.chapters) expect(states.some((s) => s.chapterId === ch.id)).toBe(true);
  });

  it('leaks no dmOnly string, monster note or DM free text at any point of any chapter', () => {
    expect(forbidden.length).toBeGreaterThan(50);
    for (const s of states) {
      const json = JSON.stringify(projectGame(s));
      for (const text of forbidden) expect(json, `leaked: ${text}`).not.toContain(text);
    }
    for (const viewer of VIEWERS) {
      const json = JSON.stringify(events.map((e) => projectEvent(e, viewer)));
      for (const text of forbidden)
        expect(json, `leaked to ${viewer}: ${text}`).not.toContain(text);
    }
  });

  it('shows only discovered places, clues and NPCs, and only chapters reached', () => {
    const p = projectGame(twoHeroes()).campaign;
    expect(p.locations.map((l) => l.id)).toEqual(['oakhollow']);
    expect(p.locations[0]!.connections).toEqual([]); // Whisperwood is not found yet
    expect(p.clues).toEqual([]);
    expect(p.npcs).toEqual([]);
    expect(p.chapters.map((c) => c.id)).toEqual(['ch1']);
    expect(p.monsters).toEqual([]);
    expect(p.items.map((i) => i.id)).not.toContain('ember-scale'); // ch5's ending gift
    const later = states.find((s) => s.chapterId === 'ch3')!;
    const q = projectGame(later).campaign;
    expect(q.chapters.map((c) => c.id)).toEqual(['ch1', 'ch2', 'ch3']);
    expect(q.locations.map((l) => l.id)).toEqual(
      expect.arrayContaining(['oakhollow', 'whisperwood']),
    );
    expect(q.locations.map((l) => l.id)).not.toContain('dragonfall-keep');
  });

  it('shows monsters by condition word, never their HP', () => {
    const fighting = states.find((s) => s.combat?.monsters.some((m) => m.hp < m.hpMax))!;
    const p = projectGame(fighting);
    for (const m of p.combat!.monsters)
      expect(Object.keys(m).sort()).toEqual(['condition', 'id', 'monsterId', 'status']);
    expect(p.combat!.monsters.map((m) => m.condition)).toEqual(
      fighting.combat!.monsters.map((m) => monsterCondition(m.hp, m.hpMax)),
    );
    expect(p.combat!.monsters.map((m) => m.condition)).not.toEqual(
      p.combat!.monsters.map(() => 'Fine'),
    );
    for (const m of p.campaign.monsters) expect(Object.keys(m).sort()).toEqual(['description', 'id', 'name']); // prettier-ignore
    expect(p).not.toHaveProperty('loot');
    expect(p).not.toHaveProperty('rolls');
    // A new engine hero field reaches players only if it is added here on purpose.
    expect(Object.keys(p.heroes[0]!).sort()).toEqual(['archetype', 'defense', 'gold', 'hp', 'hpMax', 'id', 'items', 'level', 'levelUps', 'moves', 'name', 'stats', 'tokens']); // prettier-ignore
  });

  it('shows a fallen rebuild monster as defeated, and moves by their public text', () => {
    const fighting = states.find((s) => s.combat)!;
    const fallen = {
      ...fighting,
      combat: { ...fighting.combat!, monsters: fighting.combat!.monsters.map((m) => ({ ...m, status: 'fallen' as const, rebuildIn: 2 })) }, // prettier-ignore
    };
    expect(projectGame(fallen).combat!.monsters.map((m) => m.status)).toEqual(
      fallen.combat.monsters.map(() => 'defeated'),
    );
    const moves = projectGame(fighting).campaign.archetypes.flatMap((a) => a.moves);
    // `effect` is only the mechanic's type (F63: the device's Shield Up), never its numbers.
    for (const m of moves) expect(Object.keys(m).sort()).toEqual(['description', 'effect', 'id', 'name', 'usage']); // prettier-ignore
    for (const m of moves) expect(typeof m.effect).toBe('string');
  });

  it('hides the DM levers and monster numbers in every event a player gets', () => {
    const adjusted = events.find(
      (e) => e.type === 'monster_attacked' && e.blockedBy === 'adjusted',
    );
    expect(adjusted).toBeDefined(); // the playthrough pulls the `miss` lever
    expect(projectEvent(adjusted!, 'public')).toMatchObject({ blockedBy: null });
    const started = { type: 'combat_started', encounterId: 'e', order: [], monsters: [{ id: 'g-1', monsterId: 'g', hp: 5 }] }; // prettier-ignore
    expect(projectEvent(started, 'public')!.monsters).toEqual([{ id: 'g-1', monsterId: 'g' }]);
    for (const viewer of VIEWERS)
      for (const e of events.map((x) => projectEvent(x, viewer)).filter((x) => x !== null)) {
        expect(e).not.toHaveProperty('copyOf');
        expect(e.blockedBy).not.toBe('adjusted');
        if ('monsterId' in e || e.type === 'attack_resolved')
          for (const k of ['hp', 'hpMax', 'defense']) expect(e).not.toHaveProperty(k);
      }
  });

  it('keeps only whitelisted fields on events', () => {
    const hurt = events.find((e) => e.type === 'monster_hurt')!;
    expect(projectEvent(hurt, 'public')).not.toHaveProperty('hp');
    const attack = events.find((e) => e.type === 'attack_resolved')!;
    expect(projectEvent(attack, 'public')).not.toHaveProperty('defense');
    expect(projectEvent(events.find((e) => e.type === 'damaged')!, 'public')).not.toHaveProperty('source'); // prettier-ignore
    expect(projectEvent({ type: 'monster_out', monsterId: 'skeleton-1', status: 'fallen' }, 'public')).toEqual({ type: 'monster_out', monsterId: 'skeleton-1', status: 'defeated' }); // prettier-ignore
    expect(projectEvent({ type: 'illusion_made', monsterId: 'malgrim-2', copyOf: 'malgrim-1' }, 'public')).toEqual({ type: 'illusion_made', monsterId: 'malgrim-2' }); // prettier-ignore
  });
});

describe('event visibility', () => {
  const chosen = events.find((e) => e.type === 'level_up_chosen' && e.heroId === 'pip')!;

  it('sends a hero-only event to that hero and the DM, and no one else', () => {
    expect(eventVisibility(chosen)).toBe('hero:pip');
    expect(projectEvent(chosen, 'hero:pip')).toEqual({ type: 'level_up_chosen', heroId: 'pip', choice: { kind: 'stat', stat: 'strong' } }); // prettier-ignore
    expect(projectEvent(chosen, 'hero:mira')).toBeNull();
    expect(projectEvent(chosen, 'public')).toBeNull();
    expect(projectEvent(chosen, 'dm')).toBe(chosen);
    const ready = { type: 'move_ready', heroId: 'mira', moveId: 'fireball' };
    expect(eventVisibility(ready)).toBe('hero:mira');
    expect(projectEvent(ready, 'hero:pip')).toBeNull();
  });

  it('keeps DM-only events, and any unknown event type, from every player', () => {
    for (const type of [
      'remembered',
      'encounter_adjusted',
      'round_begun',
      'made_up_event',
      'toString',
    ]) {
      expect(eventVisibility({ type })).toBe('dm');
      for (const viewer of VIEWERS) expect(projectEvent({ type, text: SECRET }, viewer)).toBeNull();
    }
  });

  it('gives public events to every viewer', () => {
    const moved = { type: 'party_moved', from: 'oakhollow', locationId: 'whisperwood' };
    expect(eventVisibility(moved)).toBe('public');
    for (const viewer of VIEWERS) expect(projectEvent(moved, viewer)).toEqual(moved);
    expect(canSee('hero:pip', 'public')).toBe(false);
    expect(canSee('dm', 'hero:pip')).toBe(false);
  });
});
