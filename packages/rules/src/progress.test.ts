// Travel, discovery, chapter end, level-up and memory notes on Dragonfall Keep, plus a scripted,
// seeded walk through chapter 1 (spec §7.5, §4.6; Binder "Leveling up"; DECISIONS 35).
import { describe, expect, it } from 'vitest';
import { apply, type ApplyResult, type Command, type GameEvent } from './apply.js';
import { twoHeroes } from './dragonfall.fixture.js';
import { seededRng, type Rng } from './rng.js';
import type { GameState } from './state.js';

const noDice: Rng = () => {
  throw new Error('no die should be rolled');
};
function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if ('rejected' in r) throw new Error(`rejected: ${r.rejected}`);
  return r;
}
const step = (s: GameState, c: Command, rng: Rng = noDice) => ok(apply(s, c, rng));
const rejected = (s: GameState, c: Command) =>
  (apply(s, c, noDice) as { rejected?: string }).rejected;
const hero = (s: GameState, id: string) => s.heroes.find((h) => h.id === id)!;
const move = (s: GameState, id: string) => hero(s, 'pip').moves.find((m) => m.id === id)!;

describe('move_party', () => {
  it('moves to a connected location and marks it discovered', () => {
    const s = twoHeroes();
    expect(s.discovered.location).toEqual(['oakhollow']);
    const r = step(s, { type: 'move_party', locationId: 'whisperwood' });
    expect(r.state.locationId).toBe('whisperwood');
    expect(r.state.discovered.location).toEqual(['oakhollow', 'whisperwood']);
    expect(r.events).toEqual([
      { type: 'party_moved', from: 'oakhollow', locationId: 'whisperwood' },
      { type: 'revealed', kind: 'location', id: 'whisperwood' },
    ]);
  });

  it('follows a connection back the other way', () => {
    let s = step(twoHeroes(), { type: 'move_party', locationId: 'whisperwood' }).state;
    s = step(s, { type: 'move_party', locationId: 'oakhollow' }).state;
    expect(s.locationId).toBe('oakhollow');
  });

  it('rejects a disconnected or unknown location, and travel in a fight', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'move_party', locationId: 'dragonfall-keep' })).toBe(
      'not_connected',
    );
    expect(rejected(s, { type: 'move_party', locationId: 'oakhollow' })).toBe('not_connected');
    expect(rejected(s, { type: 'move_party', locationId: 'narnia' })).toBe('unknown_location');
    const fighting = step(s, { type: 'start_combat', encounterId: 'e-pie-goblins' }).state;
    expect(rejected(fighting, { type: 'move_party', locationId: 'whisperwood' })).toBe(
      'no_travel_in_combat',
    );
  });
});

describe('reveal', () => {
  it.each([
    ['clue', 'purple-coins'],
    ['npc', 'mayor-bumble'],
    ['item', 'lucky-coin'],
    ['location', 'castle-brightvale'],
  ] as const)('marks %s %s discovered, once', (kind, id) => {
    const r = step(twoHeroes(), { type: 'reveal', kind, id });
    expect(r.state.discovered[kind]).toContain(id);
    expect(r.events).toEqual([{ type: 'revealed', kind, id }]);
    const again = step(r.state, { type: 'reveal', kind, id });
    expect(again.events).toEqual([]);
    expect(again.state.discovered[kind].filter((x) => x === id)).toHaveLength(1);
  });

  it('rejects an ID that does not exist, or exists only as another kind', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'reveal', kind: 'clue', id: 'secret-map' })).toBe(
      'nothing_to_reveal',
    );
    expect(rejected(s, { type: 'reveal', kind: 'npc', id: 'purple-coins' })).toBe(
      'nothing_to_reveal',
    );
    expect(rejected(s, { type: 'reveal', kind: 'toString', id: 'x' } as unknown as Command)).toBe(
      'nothing_to_reveal',
    );
  });
});

describe('complete_chapter', () => {
  it('levels every hero (+2 max HP), owes a choice, and opens the next chapter’s loot', () => {
    let s = twoHeroes();
    s = step(s, { type: 'change_gold', heroId: 'pip', delta: 3, reason: 'pies' }).state;
    const r = step(s, { type: 'complete_chapter', chapterId: 'ch1' });
    expect(r.state.chapterId).toBe('ch2');
    expect(r.state.loot).toEqual({ gold: 5, itemIds: ['snack-bag', 'owl-feather', 'potion'] });
    expect(hero(r.state, 'pip')).toMatchObject({ level: 2, hpMax: 14, hp: 14, levelUps: 1 });
    expect(hero(r.state, 'mira')).toMatchObject({ level: 2, hpMax: 10, hp: 10, levelUps: 1 });
    expect(r.events[0]).toEqual({ type: 'chapter_completed', chapterId: 'ch1', nextChapterId: 'ch2' }); // prettier-ignore
    expect(r.events).toContainEqual({ type: 'leveled_up', heroId: 'mira', level: 2, hpMax: 10, hp: 10 }); // prettier-ignore
  });

  it('leaves a knocked-out hero at 0 HP', () => {
    const s = twoHeroes();
    hero(s, 'mira').hp = 0;
    const r = step(s, { type: 'complete_chapter', chapterId: 'ch1' });
    expect(hero(r.state, 'mira')).toMatchObject({ hp: 0, hpMax: 10 });
  });

  it('rejects any chapter but the current one, and a fight in progress', () => {
    const s = twoHeroes();
    expect(rejected(s, { type: 'complete_chapter', chapterId: 'ch2' })).toBe('not_this_chapter');
    expect(rejected(s, { type: 'complete_chapter', chapterId: 'ch9' })).toBe('not_this_chapter');
    const fighting = step(s, { type: 'start_combat', encounterId: 'e-pie-goblins' }).state;
    expect(rejected(fighting, { type: 'complete_chapter', chapterId: 'ch1' })).toBe('in_combat');
  });

  it('ends the adventure after the last chapter, at level 6', () => {
    let s = twoHeroes();
    for (const ch of ['ch1', 'ch2', 'ch3', 'ch4'])
      s = step(s, { type: 'complete_chapter', chapterId: ch }).state;
    expect(hero(s, 'pip').level).toBe(5); // Level 5 for the final battle (Binder)
    const r = step(s, { type: 'complete_chapter', chapterId: 'ch5' });
    expect(r.events[0]).toEqual({ type: 'chapter_completed', chapterId: 'ch5', nextChapterId: null }); // prettier-ignore
    expect(r.state).toMatchObject({ chapterId: 'ch5', finished: true });
    expect(rejected(r.state, { type: 'complete_chapter', chapterId: 'ch5' })).toBe(
      'adventure_over',
    );
  });
});

describe('choose_level_up', () => {
  const leveled = () => step(twoHeroes(), { type: 'complete_chapter', chapterId: 'ch1' }).state;

  it('+1 to a stat uses up the choice', () => {
    const r = step(leveled(), {
      type: 'choose_level_up',
      heroId: 'pip',
      choice: { kind: 'stat', stat: 'quick' },
    });
    expect(hero(r.state, 'pip').stats).toEqual({ strong: 3, quick: 2, clever: 0 });
    expect(hero(r.state, 'pip').levelUps).toBe(0);
    expect(r.events).toEqual([
      { type: 'level_up_chosen', heroId: 'pip', choice: { kind: 'stat', stat: 'quick' } },
    ]);
    expect(
      rejected(r.state, {
        type: 'choose_level_up',
        heroId: 'pip',
        choice: { kind: 'stat', stat: 'quick' },
      }),
    ).toBe('no_level_up');
  });

  it('+1 use of a once-per-rest move, which use checks honour', () => {
    const s = step(leveled(), {
      type: 'choose_level_up',
      heroId: 'pip',
      choice: { kind: 'move', moveId: 'mighty-swing' },
    }).state;
    expect(move(s, 'mighty-swing')).toMatchObject({ used: 0, max: 2 });
  });

  it('rejects a per-fight move, an unknown move or stat, and a hero with nothing owed', () => {
    const s = leveled();
    const choose = (choice: unknown) =>
      rejected(s, { type: 'choose_level_up', heroId: 'pip', choice } as Command);
    expect(choose({ kind: 'move', moveId: 'shield-up' })).toBe('not_a_rest_move');
    expect(choose({ kind: 'move', moveId: 'fireball' })).toBe('unknown_move');
    expect(choose({ kind: 'stat', stat: 'wisdom' })).toBe('bad_choice');
    expect(choose({ kind: 'stat', stat: 'toString' })).toBe('bad_choice');
    expect(choose({ kind: 'stat', stat: '__proto__' })).toBe('bad_choice');
    expect(choose({ kind: 'potion' })).toBe('bad_choice');
    expect(hero(s, 'pip')).toMatchObject({
      levelUps: 1,
      stats: { strong: 3, quick: 1, clever: 0 },
    });
    expect(
      rejected(twoHeroes(), {
        type: 'choose_level_up',
        heroId: 'pip',
        choice: { kind: 'stat', stat: 'strong' },
      }),
    ).toBe('no_level_up');
  });
});

describe('remember', () => {
  it('emits the trimmed note as an event and changes no state', () => {
    const s = twoHeroes();
    const r = step(s, {
      type: 'remember',
      kind: 'promise',
      text: '  Sir Pip promised Mayor Bumble to bring the bell back.  ',
      entityIds: ['pip', 'mayor-bumble', 'pip'],
    });
    expect(r.events).toEqual([
      {
        type: 'remembered',
        kind: 'promise',
        text: 'Sir Pip promised Mayor Bumble to bring the bell back.',
        entityIds: ['pip', 'mayor-bumble'],
      },
    ]);
    const { campaign: _, ...before } = s;
    const { campaign: __, ...after } = r.state;
    expect(after).toEqual(before);
  });

  it('accepts exactly 200 characters and rejects 201, blank text, a bad kind or entity', () => {
    const s = twoHeroes();
    const note = (text: string, kind = 'npc_fact', entityIds = ['ember']) =>
      apply(s, { type: 'remember', kind, text, entityIds } as Command, noDice);
    expect('state' in note('a'.repeat(200))).toBe(true);
    expect(note('a'.repeat(201))).toMatchObject({ rejected: 'bad_note' });
    expect(note('   ')).toMatchObject({ rejected: 'bad_note' });
    expect(note('Ember likes pie.', 'gossip')).toMatchObject({ rejected: 'bad_note' });
    expect(note('Ember likes pie.', 'npc_fact', ['smaug'])).toMatchObject({
      rejected: 'unknown_entity',
    });
  });
});

describe('a scripted, seeded walk through Dragonfall Keep chapter 1', () => {
  /** Opening, the pie goblins fight, the purple coins, loot, chapter end, level-up, on to Whisperwood. */
  function walk(seed: number) {
    const rng = seededRng(seed);
    let s = twoHeroes();
    const log: GameEvent[] = [];
    const run = (c: Command) => {
      const r = step(s, c, rng);
      s = r.state;
      log.push(...r.events);
    };

    run({ type: 'begin_round' });
    run({ type: 'reveal', kind: 'npc', id: 'mayor-bumble' });
    run({ type: 'reveal', kind: 'npc', id: 'pip' });
    run({ type: 'begin_round' });
    run({ type: 'start_combat', encounterId: 'e-pie-goblins' });
    for (let i = 0; i < 200 && s.combat!.monsters.some((m) => m.status === 'active'); i++) {
      const c = s.combat!;
      const id = c.order[c.turn]!;
      const target = c.monsters.find((m) => m.status === 'active')!;
      if (s.heroes.some((h) => h.id === id)) {
        run({ type: 'roll', heroId: id });
        const stat = id === 'mira' ? 'clever' : 'strong';
        run({ type: 'resolve_attack', heroId: id, targetId: target.id, stat, rollId: s.combat!.attackRollId! }); // prettier-ignore
      } else {
        const victim = s.heroes.find((h) => h.hp > 0)!;
        run({ type: 'monster_attack', monsterId: id, targetHeroId: victim.id });
      }
    }
    run({ type: 'end_combat', outcome: 'won' });
    run({ type: 'begin_round' });
    run({ type: 'reveal', kind: 'clue', id: 'purple-coins' });
    run({ type: 'give_item', heroId: 'mira', itemId: 'lucky-coin' });
    run({ type: 'change_gold', heroId: 'pip', delta: 6, reason: 'goblin pockets' });
    run({ type: 'change_gold', heroId: 'mira', delta: 4, reason: 'goblin pockets' });
    run({ type: 'award_token', heroId: 'pip', reason: 'brave' });
    run({
      type: 'remember',
      kind: 'unfinished',
      text: 'The goblins say the Purple Wizard pays them to cause trouble.',
      entityIds: ['purple-coins'],
    });
    if (s.heroes.some((h) => h.hp < h.hpMax)) run({ type: 'rest', kind: 'long' });
    run({ type: 'complete_chapter', chapterId: 'ch1' });
    run({ type: 'choose_level_up', heroId: 'pip', choice: { kind: 'stat', stat: 'strong' } });
    run({ type: 'choose_level_up', heroId: 'mira', choice: { kind: 'move', moveId: 'fireball' } }); // prettier-ignore
    run({ type: 'begin_round' });
    run({ type: 'move_party', locationId: 'whisperwood' });
    run({ type: 'reveal', kind: 'npc', id: 'professor-hoot' });
    const { campaign: _, ...state } = s;
    return { state, log };
  }

  it('reaches chapter 2 in Whisperwood with the expected heroes', () => {
    const { state, log } = walk(7);
    expect(state).toMatchObject({
      chapterId: 'ch2',
      locationId: 'whisperwood',
      combat: null,
      finished: false,
      loot: { gold: 5, itemIds: ['snack-bag', 'owl-feather', 'potion'] },
      discovered: {
        location: ['oakhollow', 'whisperwood'],
        clue: ['purple-coins'],
        npc: ['mayor-bumble', 'pip', 'professor-hoot'],
        item: [],
      },
    });
    expect(state.heroes[0]).toMatchObject({ id: 'pip', level: 2, hpMax: 14, hp: 14, gold: 11, tokens: 1, levelUps: 0, stats: { strong: 4, quick: 1, clever: 0 } }); // prettier-ignore
    expect(state.heroes[1]).toMatchObject({ id: 'mira', level: 2, hpMax: 10, hp: 10, gold: 9, levelUps: 0 }); // prettier-ignore
    expect(state.heroes[1]!.items).toContain('lucky-coin');
    expect(state.heroes[1]!.moves.find((m) => m.id === 'fireball')!.max).toBe(2);
    expect(log.filter((e) => e.type === 'combat_ended')).toEqual([
      { type: 'combat_ended', encounterId: 'e-pie-goblins', outcome: 'won' },
    ]);
    expect({ state, log }).toMatchSnapshot();
  });

  it('gives the same state and events for the same seed', () => {
    expect(walk(7)).toEqual(walk(7));
  });
});
