import type { PlayerGame, TableStreamEvent, TableView } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import {
  cardState,
  chapterEnd,
  orderNames,
  roundLine,
  secondsLeft,
  turnOf,
  tvAfter,
  tvStart,
  type Tv,
} from './tv';

const table: TableView = {
  id: 't1',
  playthroughId: 'p1',
  title: 'Dragonfall Keep',
  code: 'KQXT',
  joinToken: 'A'.repeat(22),
  status: 'lobby',
  sessionNo: 1,
  lobbyUntil: '2026-12-05T19:00:00.000Z',
  lastTime: null,
  seats: [1, 2].map((n) => ({ seatNo: n, heroId: `h${n}`, name: n === 1 ? 'Wren' : 'Bramble', archetype: 'protector', taken: false })), // prettier-ignore
};

const game = {
  campaign: {
    monsters: [{ id: 'goblin', name: 'Goblin archer', description: '' }],
    archetypes: [],
    items: [],
    locations: [],
    npcs: [],
  },
  heroes: [
    { id: 'h1', name: 'Wren' },
    { id: 'h2', name: 'Bramble' },
  ],
  combat: { monsters: [{ id: 'm1', monsterId: 'goblin', status: 'active', condition: 'Fine' }] },
} as unknown as PlayerGame;

const ev = (event: Record<string, unknown>): TableStreamEvent => ({
  type: 'tool_event',
  event: event as { type: string },
});
const run = (msgs: TableStreamEvent[], tv: Tv = tvStart(table)) => msgs.reduce(tvAfter, tv);

describe('the TV from its stream', () => {
  it('starts from the table: its seats, no story, nothing pending', () => {
    const tv = tvStart(table);
    expect(tv).toMatchObject({ seats: table.seats, replies: [], writing: false, round: null, lastRoll: null, ended: false }); // prettier-ignore
  });

  it('seats and the join notice come from the table’s rows', () => {
    const tv = run([ev({ type: 'seat_joined', seatNo: 2, heroId: 'h2', name: 'Bramble' })]);
    expect(tv.seats.map((s) => s.taken)).toEqual([false, true]);
    expect(tv.notice).toBe('Someone joined Seat 2: Bramble');
  });

  it('a new playthrough: kids make heroes at their seats, and the game’s start leaves only those seats (F64)', () => {
    const open = { ...table, seats: [1, 2, 3, 4].map((n) => ({ seatNo: n, heroId: null, name: null, archetype: null, taken: false })) }; // prettier-ignore
    const tv = run(
      [
        ev({ type: 'seat_joined', seatNo: 3, heroId: null, name: null }),
        ev({ type: 'hero_created', seatNo: 3, heroId: 'h1', name: 'Wren', archetype: 'brain' }),
        { type: 'state', state: game },
      ],
      tvStart(open),
    );
    expect(tv.seats).toEqual([{ seatNo: 3, heroId: 'h1', name: 'Wren', archetype: 'brain', taken: true }]); // prettier-ignore
    expect(tv.pending).toEqual([]); // a hero's creation is no story chip
  });

  it('writing, then a checked reply with the chips of the events before it, newest three kept', () => {
    const tv = run([
      { type: 'state', state: game },
      { type: 'writing' },
      ev({ type: 'damaged', heroId: 'h2', amount: 2, hp: 10 }),
      ev({ type: 'round_started', round: 2 }),
    ]);
    expect(tv.writing).toBe(true);
    const after = tvAfter(tv, { type: 'reply', text: 'Ouch! Bramble trips.' });
    expect(after.writing).toBe(false);
    expect(after.pending).toEqual([]);
    // The TV is nobody's hero, so every chip names its hero (I-2).
    expect(after.replies).toEqual([{ id: 1, text: 'Ouch! Bramble trips.', chips: [{ type: 'hp', amount: -2, hero: 'Bramble' }] }]); // prettier-ignore
    const more = run(
      ['A.', 'B.', 'C.'].map((text) => ({ type: 'reply', text }) as const),
      after,
    );
    expect(more.replies.map((r) => [r.id, r.text])).toEqual([
      [2, 'A.'],
      [3, 'B.'],
      [4, 'C.'],
    ]);
  });

  it('a reply before any game state has no chips', () => {
    const tv = run([ev({ type: 'gold_changed', heroId: 'h1', delta: 5, gold: 5 }), { type: 'reply', text: 'Hi.' }]); // prettier-ignore
    expect(tv.replies).toEqual([{ id: 1, text: 'Hi.', chips: [] }]);
  });

  it('the last roll: a hero’s check, a hero’s attack, a monster’s attack; an unrolled one is skipped', () => {
    const check = run([
      { type: 'state', state: game },
      ev({ type: 'check_resolved', heroId: 'h1', stat: 'quick', d20: 14, total: 17, target: 10, success: true }), // prettier-ignore
    ]);
    expect(check.lastRoll).toEqual({ die: 14, line: 'Wren: 14 + 3 Quick = 17', detail: 'Needed 10 · Success!' }); // prettier-ignore
    const attack = tvAfter(check, ev({ type: 'attack_resolved', heroId: 'h2', stat: 'strong', d20: 5, total: 7, hit: false })); // prettier-ignore
    expect(attack.lastRoll).toEqual({ die: 5, line: 'Bramble: 5 + 2 Strong = 7', detail: 'Miss!' });
    const monster = tvAfter(attack, ev({ type: 'monster_attacked', monsterId: 'm1', heroId: 'h2', total: 9, target: 13, hit: false })); // prettier-ignore
    expect(monster.lastRoll).toEqual({ die: 9, line: 'Goblin archer: 9', detail: 'Needed 13 to hit Bramble · Miss!' }); // prettier-ignore
    const auto = tvAfter(monster, ev({ type: 'check_resolved', heroId: 'h1', stat: 'quick', d20: null, total: null, target: 10, success: true })); // prettier-ignore
    expect(auto.lastRoll).toBe(monster.lastRoll);
    // Each roll counts once, for the big center die (F65); a chip that isn't a roll doesn't.
    expect([check.rolls, attack.rolls, monster.rolls, auto.rolls]).toEqual([1, 2, 3, 3]);
    expect(tvAfter(auto, ev({ type: 'gold_changed', heroId: 'h1', delta: 1, gold: 1 })).rolls).toBe(3); // prettier-ignore
  });

  it('the chapter end: the finished chapter and the seated kids still picking a level-up (F65)', () => {
    const chapters = [
      { id: 'ch1', number: 1, title: 'The Goblin Gate' },
      { id: 'ch2', number: 2, title: 'The Swamp' },
    ];
    const at = (levelUps: number[], extra: object = {}) =>
      ({
        ...game,
        chapterId: 'ch2',
        finished: false,
        campaign: { ...game.campaign, chapters },
        heroes: [...game.heroes, { id: 'c1', name: 'Knight Friend' }].map((h, i) => ({ ...h, levelUps: levelUps[i] ?? 0 })), // prettier-ignore
        ...extra,
      }) as unknown as PlayerGame;
    const seated = run([ev({ type: 'seat_joined', seatNo: 1, heroId: 'h1', name: 'Wren' }), ev({ type: 'seat_joined', seatNo: 2, heroId: 'h2', name: 'Bramble' })]); // prettier-ignore
    const end = (g: PlayerGame) => chapterEnd(tvAfter(seated, { type: 'state', state: g }));
    expect(end(at([1, 1, 1]))).toEqual({ number: 1, title: 'The Goblin Gate', choosing: ['Wren', 'Bramble'], seated: 2 }); // prettier-ignore
    // Chapter numbers may skip: the one before in number order.
    const skips = at([1, 1], { campaign: { ...game.campaign, chapters: [{ ...chapters[1], number: 5 }, { ...chapters[0], number: 2 }] } }); // prettier-ignore
    expect(end(skips)?.number).toBe(2);
    expect(end(at([0, 1, 1]))?.choosing).toEqual(['Bramble']);
    // The companion has no device to pick on; it isn't waited for.
    expect(end(at([0, 0, 1]))).toBeNull();
    expect(end(at([1, 1], { chapterId: 'ch1' }))).toBeNull(); // no chapter before the first
    expect(end(at([1, 1], { finished: true }))).toBeNull(); // the adventure is over
    expect(chapterEnd(tvStart(table))).toBeNull();
  });

  it('the round: who it waits for, how many are ready; writing closes it', () => {
    const tv = run([
      { type: 'state', state: game },
      {
        type: 'round',
        endsAt: '2026-12-05T18:01:00.000Z',
        heroes: { h1: 'ready', h2: 'thinking' },
      },
    ]);
    expect(roundLine(tv)).toEqual({ waiting: ['Bramble'], ready: 1, total: 2 });
    expect(tvAfter(tv, { type: 'writing' }).round).toBeNull();
    expect(roundLine(tvStart(table))).toBeNull();
    // A DM call that wrote no reply (failed, paused) ends when the next round opens.
    const reopened = tvAfter(tvAfter(tv, { type: 'writing' }), { type: 'round', endsAt: '2026-12-05T18:02:00.000Z', heroes: {} }); // prettier-ignore
    expect(reopened).toMatchObject({
      writing: false,
      round: { endsAt: '2026-12-05T18:02:00.000Z' },
    });
  });

  it('the session’s end stops the round and the quill', () => {
    const tv = run([{ type: 'writing' }, ev({ type: 'table_ended' })]);
    expect(tv).toMatchObject({ ended: true, writing: false, round: null });
  });
});

describe('the 60 s ring', () => {
  it('counts whole seconds down to 0 and never above 60', () => {
    const now = Date.parse('2026-12-05T18:00:00.000Z');
    expect(secondsLeft('2026-12-05T18:00:42.000Z', now)).toBe(42);
    expect(secondsLeft('2026-12-05T18:00:41.200Z', now)).toBe(42);
    expect(secondsLeft('2026-12-05T17:59:00.000Z', now)).toBe(0);
    expect(secondsLeft('2026-12-05T18:05:00.000Z', now)).toBe(60);
    expect(secondsLeft('nonsense', now)).toBe(0);
  });
});

describe('combat and spotlight on the TV (F62)', () => {
  const fight = {
    ...game,
    heroes: [
      { id: 'h1', name: 'Wren', hp: 9 },
      { id: 'h2', name: 'Bramble', hp: 10 },
      { id: 'h3', name: 'Pip', hp: 0 },
    ],
    combat: {
      order: ['h1', 'h2', 'h3', 'm1', 'm2', 'm3'],
      turn: 0,
      monsters: [
        { id: 'm1', monsterId: 'goblin', status: 'active', condition: 'Wobbly' },
        { id: 'm2', monsterId: 'goblin', status: 'active', condition: 'Fine' },
        { id: 'm3', monsterId: 'goblin', status: 'fled', condition: 'Fine' },
      ],
    },
  } as unknown as PlayerGame;
  const at = (heroes: Record<string, 'waiting' | 'thinking' | 'ready'>, mode: 'combat' | 'spotlight') =>
    run([{ type: 'state', state: fight }, { type: 'round', endsAt: '2026-12-05T18:01:00.000Z', heroes, mode }]); // prettier-ignore

  it('the hero on turn, who is next, and the rest watching', () => {
    const tv = at({ h1: 'thinking', h2: 'waiting' }, 'combat');
    expect(turnOf(tv)).toEqual({ mode: 'combat', asked: ['h1'], next: 'h2' });
    expect([cardState(tv, 'h1'), cardState(tv, 'h2')]).toEqual(['turn', 'next']);
    const later = at({ h1: 'waiting', h2: 'thinking' }, 'combat');
    expect(turnOf(later)!.next).toBe('h1'); // the order wraps past the monsters
    expect(roundLine(later)).toEqual({ waiting: ['Bramble'], ready: 0, total: 1 });
  });

  it('the order line: standing heroes and monsters, a run of one kind named once', () => {
    expect(orderNames(fight)).toEqual(['Wren', 'Bramble', 'Goblin archer']);
    expect(orderNames({ ...game, combat: null })).toEqual([]);
  });

  it('a spotlight: its heroes lit, the others listening; a party round keeps the plain states', () => {
    const tv = at({ h1: 'waiting', h2: 'thinking' }, 'spotlight');
    expect([cardState(tv, 'h1'), cardState(tv, 'h2')]).toEqual(['listening', 'spotlight']);
    const party = run([{ type: 'round', endsAt: '2026-12-05T18:01:00.000Z', heroes: { h1: 'ready', h2: 'thinking' } }]); // prettier-ignore
    expect(turnOf(party)!.mode).toBe('party');
    expect([cardState(party, 'h1'), cardState(party, 'h2'), cardState(party, 'h9')]).toEqual(['ready', 'thinking', null]); // prettier-ignore
  });
});
