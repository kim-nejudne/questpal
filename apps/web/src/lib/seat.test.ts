import { KID_NOTES, projectGame, type Campaign, type PlayerGame, type ProjectableState, type SeatInfo, type TableStreamEvent } from '@questpal/shared'; // prettier-ignore
import dragonfall from '@questpal/shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import { askOf, gearOf, levelUpOf, movesOf, myHero, noteOf, orderPills, questOf, rollAsk, seatAfter, seatStart, thinkingLine, withMove, type Seat } from './seat'; // prettier-ignore

const info: SeatInfo = {
  tableId: 't1',
  seatNo: 1,
  heroId: 'h1',
  title: 'Dragonfall Keep',
  themeId: 'fantasy',
  status: 'playing',
  started: true,
  mic: true,
  realDice: false,
  seats: [1, 2, 3].map((n) => ({ seatNo: n, heroId: `h${n}`, name: null, archetype: null, taken: n < 3 })), // prettier-ignore
};
const game = {
  heroes: [
    { id: 'h1', name: 'Wren', hp: 9 },
    { id: 'h2', name: 'Bramble', hp: 12 },
    { id: 'h3', name: 'Pip', hp: 8 },
  ],
  campaign: { archetypes: [], monsters: [] },
  combat: null,
} as unknown as PlayerGame;
const CHOICES = [
  { text: 'Sneak past the guard', icon: 'sneak' },
  { text: 'Ask him about Ember', icon: 'talk' },
  { text: 'Wave hello', icon: 'help' },
  { text: 'A fourth one', icon: 'other' },
] as const;
const round = (
  heroes: Record<string, 'waiting' | 'thinking' | 'ready'>,
  mode?: 'party' | 'spotlight' | 'combat',
): TableStreamEvent => ({ type: 'round', endsAt: '2026-12-05T19:00:42.000Z', heroes, mode });
const run = (msgs: TableStreamEvent[], s: Seat = seatStart(info)) => msgs.reduce(seatAfter, s);

describe('the seat from its stream', () => {
  it('waits in the lobby until the story starts', () => {
    expect(askOf(seatStart(info), 'h1')).toEqual({ kind: 'lobby' });
    expect(askOf(run([{ type: 'state', state: game }]), 'h1')).toEqual({ kind: 'lobby' });
  });

  it('keeps the newest reply’s suggestions (three at most) until the round goes to the DM', () => {
    const s = run([{ type: 'state', state: game }, { type: 'reply', text: 'What now?', choices: [...CHOICES] }]); // prettier-ignore
    expect(s.choices.map((c) => c.text)).toEqual(CHOICES.slice(0, 3).map((c) => c.text));
    expect(run([round({ h1: 'thinking' })], s).choices).toHaveLength(3);
    const writing = run([{ type: 'writing' }], s);
    expect(writing.choices).toEqual([]);
    expect(askOf(writing, 'h1')).toEqual({ kind: 'writing' });
    expect(run([{ type: 'reply', text: 'Hm.' }], writing).choices).toEqual([]);
  });

  it('drops malformed suggestions instead of breaking', () => {
    const bad = [{ text: 'Ok', icon: 'talk' }, { text: 3, icon: 'talk' }, { text: 'No icon', icon: 'laser' }, null]; // prettier-ignore
    const s = run([{ type: 'reply', text: 'Hi', choices: bad as never }]);
    expect(s.choices).toEqual([{ text: 'Ok', icon: 'talk' }]);
    expect(run([{ type: 'reply', text: 'Hi', choices: 'nope' as never }]).choices).toEqual([]);
  });

  it('asks while a round is open, naming the others still thinking', () => {
    const s = run([
      { type: 'state', state: game },
      { type: 'reply', text: 'Go!' },
    ]);
    expect(askOf(s, 'h1')).toEqual({ kind: 'listen' });
    const open = run([round({ h1: 'thinking', h2: 'thinking', h3: 'ready' })], s);
    expect(askOf(open, 'h1')).toEqual({ kind: 'asking', endsAt: '2026-12-05T19:00:42.000Z', thinking: ['Bramble'], mode: 'party', mine: true, asked: ['Wren', 'Bramble', 'Pip'], next: false }); // prettier-ignore
    expect(askOf(open, 'h3')).toMatchObject({ thinking: ['Wren', 'Bramble'] });
  });

  it('a knocked-out hero waits for a friend; the end beats everything', () => {
    const down = { ...game, heroes: game.heroes.map((h) => (h.id === 'h1' ? { ...h, hp: 0 } : h)) };
    const s = run([{ type: 'state', state: down }, { type: 'reply', text: 'Oof.' }, round({ h1: 'thinking' })]); // prettier-ignore
    expect(askOf(s, 'h1')).toEqual({ kind: 'out' });
    expect(askOf(s, 'h2')).toMatchObject({ kind: 'asking' });
    const ended = run([{ type: 'tool_event', event: { type: 'table_ended' } }], s);
    expect(askOf(ended, 'h1')).toEqual({ kind: 'ended' });
    expect(ended.choices).toEqual([]);
  });

  it('shows only its own held-back note, our words (F67)', () => {
    const s = run([{ type: 'state', state: game }, { type: 'reply', text: 'Go!' }, { type: 'round', endsAt: '2026-12-05T19:00:42.000Z', heroes: { h1: 'thinking', h2: 'thinking' }, notes: { h2: 'personal-info' } }]); // prettier-ignore
    expect(noteOf(s, 'h2')).toBe(KID_NOTES['personal-info']);
    expect(noteOf(s, 'h1')).toBeNull();
    expect(noteOf(run([{ type: 'writing' }], s), 'h2')).toBeNull(); // gone once the round goes to the DM
  });

  it('a worry pause stops the round on every device until a new round opens (F67)', () => {
    const s = run([{ type: 'state', state: game }, { type: 'reply', text: 'Go!' }, round({ h1: 'thinking' })]); // prettier-ignore
    const paused = run([{ type: 'paused' }], s);
    expect(askOf(paused, 'h1')).toEqual({ kind: 'paused' });
    expect(paused.round).toBeNull();
    expect(askOf(run([round({ h1: 'thinking' })], paused), 'h1')).toMatchObject({ kind: 'asking' });
    expect(askOf(run([{ type: 'tool_event', event: { type: 'table_ended' } }], paused), 'h1')).toEqual({ kind: 'ended' }); // prettier-ignore
  });

  it('finds its own hero, and none before heroes exist', () => {
    const s = run([{ type: 'state', state: game }]);
    expect(myHero(s, 'h2')?.name).toBe('Bramble');
    expect(myHero(s, null)).toBeNull();
    expect(myHero(seatStart(info), 'h1')).toBeNull();
  });

  it('says who is thinking in words', () => {
    expect(thinkingLine([])).toBe('');
    expect(thinkingLine(['Bramble'])).toBe('Bramble is thinking');
    expect(thinkingLine(['Bramble', 'Pip', 'Ash'])).toBe('Bramble, Pip and Ash are thinking');
  });
});

describe('the seat in a fight (F62)', () => {
  const fight = {
    ...game,
    campaign: { archetypes: [], monsters: [{ id: 'goblin', name: 'Goblin' }] },
    combat: {
      order: ['h3', 'h2', 'h1', 'm1', 'm2'],
      turn: 1,
      monsters: ['m1', 'm2'].map((id) => ({ id, monsterId: 'goblin', status: 'active', condition: 'Fine' })), // prettier-ignore
    },
  } as unknown as PlayerGame;
  const s = run([
    { type: 'state', state: fight },
    { type: 'reply', text: 'Goblins!' },
    round({ h1: 'waiting', h2: 'thinking', h3: 'waiting' }, 'combat'),
  ]);

  it('locks every device but the one on turn, and tells the next hero', () => {
    expect(askOf(s, 'h2')).toMatchObject({ mode: 'combat', mine: true, asked: ['Bramble'] });
    expect(askOf(s, 'h1')).toMatchObject({ mode: 'combat', mine: false, asked: ['Bramble'], next: true }); // prettier-ignore
    expect(askOf(s, 'h3')).toMatchObject({ mine: false, next: false });
  });

  it('shows the order as pills: who went, who is on, you, then the goblins once', () => {
    const pill = (name: string, now = false, me = false, done = false) => ({ name, now, me, done });
    expect(orderPills(s, 'h1')).toEqual([pill('Pip', false, false, true), pill('Bramble', true), pill('Wren', false, true), pill('Goblin')]); // prettier-ignore
    expect(orderPills(s, 'h3')[0]).toEqual(pill('Pip', false, true, true)); // "You ✓"
    expect(orderPills(run([{ type: 'state', state: game }]), 'h1')).toEqual([]);
  });

  it('a spotlight asks only its heroes', () => {
    const lit = run([round({ h1: 'waiting', h2: 'thinking', h3: 'waiting' }, 'spotlight')], s);
    expect(askOf(lit, 'h1')).toMatchObject({ mode: 'spotlight', mine: false, asked: ['Bramble'], next: false }); // prettier-ignore
  });
});

/** Dragonfall Keep mid-chapter 1, everything found, Wren the protector hurt and out of one move. */
function keep(): PlayerGame {
  const campaign = dragonfall as unknown as Campaign;
  const all = <K extends 'locations' | 'clues' | 'npcs' | 'items'>(k: K) => campaign[k].map((x) => x.id); // prettier-ignore
  const state: ProjectableState = {
    campaign,
    chapterId: 'ch1',
    locationId: 'oakhollow',
    round: 3,
    finished: false,
    heroes: [
      {
        id: 'h1', name: 'Wren', archetype: 'protector', stats: { strong: 3, quick: 1, clever: 0 },
        hp: 9, hpMax: 12, defense: 13, gold: 5, tokens: 1, level: 1, levelUps: 0,
        items: ['sword', 'shield', 'potion', 'potion'],
        moves: [
          { id: 'mighty-swing', usage: 'per-rest', used: 1, max: 1 },
          { id: 'shield-up', usage: 'per-fight', used: 0, max: 1 },
        ],
      }, // prettier-ignore
    ],
    pendingChecks: { h1: { checkId: 'c1', stat: 'strong', difficulty: 'normal', target: 12, advantage: false, rollId: null } }, // prettier-ignore
    lastFailed: {},
    combat: null,
    discovered: { location: all('locations'), clue: all('clues'), npc: all('npcs'), item: all('items') }, // prettier-ignore
  };
  return projectGame(state);
}

/** Every string under a `dmOnly` key in the campaign. */
function dmOnlyTexts(v: unknown, under = false): string[] {
  if (typeof v === 'string') return under ? [v] : [];
  if (Array.isArray(v)) return v.flatMap((x) => dmOnlyTexts(x, under));
  if (v && typeof v === 'object')
    return Object.entries(v).flatMap(([k, x]) => dmOnlyTexts(x, under || k === 'dmOnly'));
  return [];
}

describe('the hero, gear, rolls and quest log (F63)', () => {
  const game = keep();
  const hero = game.heroes[0]!;

  it('lists moves with what is left, and knows Shield Up from its public effect', () => {
    expect(movesOf(game, hero)).toEqual([
      { id: 'mighty-swing', name: expect.any(String), when: 'once per rest', left: 0, max: 1, shield: false }, // prettier-ignore
      {
        id: 'shield-up',
        name: 'Shield Up!',
        when: 'once per fight',
        left: 1,
        max: 1,
        shield: true,
      },
    ]);
    expect(movesOf(null, hero)).toEqual([]);
  });

  it('names the gear and counts potions apart', () => {
    expect(gearOf(game, hero)).toEqual({ names: ['Sword', 'Shield'], potions: 2 });
  });

  it('adds “I use <move>” to the draft, within the limit', () => {
    expect(withMove('', 'Animal Friend: Shadow', 280)).toBe('I use Animal Friend: Shadow.');
    expect(withMove('I jump', 'Sneaky', 280)).toBe('I jump. I use Sneaky.');
    expect(withMove('I jump!', 'Sneaky', 280)).toBe('I jump! I use Sneaky.');
    expect(withMove('x'.repeat(279), 'Sneaky', 280)).toHaveLength(280);
  });

  it('asks for the DM’s check without its target, and offers a reroll only from the engine', () => {
    expect(rollAsk(game, 'h1')).toEqual({ check: { stat: 'strong', bonus: 3, advantage: false }, canReroll: false }); // prettier-ignore
    expect(JSON.stringify(rollAsk(game, 'h1'))).not.toContain('12');
    expect(rollAsk({ ...game, checks: {}, canReroll: ['h1'] }, 'h1')).toEqual({ check: null, canReroll: true }); // prettier-ignore
    expect(rollAsk(game, 'nobody')).toBeNull();
  });

  it('the projected tabs hold no dmOnly text', () => {
    const secrets = dmOnlyTexts(dragonfall).filter((t) => t.includes(' ')); // prose, not ids
    expect(secrets.length).toBeGreaterThan(10);
    const shown = JSON.stringify([questOf(game), movesOf(game, hero), gearOf(game, hero), game]);
    for (const t of secrets) expect(shown).not.toContain(t);
    const quest = questOf(game)!;
    expect(quest.chapter).toMatchObject({ number: 1 });
    expect(quest.place).toBeTruthy();
    expect(quest.clues.length).toBeGreaterThan(0);
  });

  it('the level-up card: +1 to each stat or one more use of a once-per-rest move, only while owed (F65)', () => {
    expect(levelUpOf(game, hero)).toBeNull(); // nothing owed
    const owed = { ...hero, level: 2, hpMax: 14, levelUps: 1 };
    const up = levelUpOf(game, owed)!;
    expect(up).toMatchObject({ level: 2, hpMax: 14 });
    expect(up.options.map((o) => o.label)).toEqual([
      '+1 Strong (now 3)',
      '+1 Quick (now 1)',
      '+1 Clever (now 0)',
      `${movesOf(game, hero)[0]!.name}: 2 uses per rest`, // Shield Up! is once per fight: not offered
    ]);
    expect(up.options.map((o) => o.choice)).toEqual([
      { kind: 'stat', stat: 'strong' },
      { kind: 'stat', stat: 'quick' },
      { kind: 'stat', stat: 'clever' },
      { kind: 'move', moveId: 'mighty-swing' },
    ]);
    expect(levelUpOf({ ...game, finished: true }, owed)).toBeNull(); // the adventure is over
  });

  it('keeps the whole story, not only the last three replies', () => {
    const s = run(
      Array.from({ length: 5 }, (_, i) => ({ type: 'reply', text: `Part ${i}` }) as const),
    );
    expect(s.story).toEqual(['Part 0', 'Part 1', 'Part 2', 'Part 3', 'Part 4']);
    expect(s.replies).toHaveLength(3);
  });
});
