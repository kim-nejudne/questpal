import type { PlayerGame, SeatInfo, TableStreamEvent } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { askOf, myHero, seatAfter, seatStart, thinkingLine, type Seat } from './seat';

const info: SeatInfo = {
  tableId: 't1',
  seatNo: 1,
  heroId: 'h1',
  title: 'Dragonfall Keep',
  themeId: 'fantasy',
  status: 'playing',
  mic: true,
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
const round = (heroes: Record<string, 'waiting' | 'thinking' | 'ready'>): TableStreamEvent => ({
  type: 'round',
  endsAt: '2026-12-05T19:00:42.000Z',
  heroes,
});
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
    expect(askOf(open, 'h1')).toEqual({ kind: 'asking', endsAt: '2026-12-05T19:00:42.000Z', thinking: ['Bramble'] }); // prettier-ignore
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
