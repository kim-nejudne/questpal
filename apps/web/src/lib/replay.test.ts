import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chipText } from '../components/event-chip';
import type { DemoExport, DemoTraceTurn } from '@questpal/shared';
import {
  buildReplay,
  clipLink,
  clipOf,
  CLIP_MS,
  firstStep,
  nextStep,
  parseReplay,
  storyOf,
  type Replay,
} from './replay';

const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../public/replays/demo.json'), 'utf8'),
) as unknown;

describe('replay', () => {
  // File-agnostic: Kim replaces the scripted fixture with a real export (A10).
  it('the committed replay has 🔧 traces for its turns, and its chips can jump to their tool calls', () => {
    const r = parseReplay(fixture);
    const ids = [...new Set(r.frames.map((f) => f.turnId))];
    expect(r.trace?.turns.length).toBeGreaterThan(0);
    expect(ids.every((id) => r.trace!.turns.some((t) => t.turnId === id))).toBe(true);
    expect(storyOf(r).map((t) => t.turnId)).toEqual(ids);
    const jumps = r.frames.flatMap((f) => ('chip' in f && f.chip.tool ? [f] : []));
    expect(jumps.length).toBeGreaterThan(0);
    for (const f of jumps) {
      const calls = r.trace!.turns.find((t) => t.turnId === f.turnId)!.tools;
      expect(calls.map((c) => c.name)).toContain((f as { chip: { tool: string } }).chip.tool);
    }
  });

  it('the committed replay clips to about 12 s with narration, chips and choices', () => {
    const clip = clipOf(parseReplay(fixture));
    expect(clip.durationMs).toBeGreaterThanOrEqual(10_000);
    expect(clip.durationMs).toBeLessThanOrEqual(CLIP_MS);
    expect(clip.frames.some((f) => 'narration' in f)).toBe(true);
    expect(clip.frames.some((f) => 'choices' in f)).toBe(true);
    for (const f of clip.frames) if ('chip' in f) expect(chipText(f.chip)).not.toBe('');
  });

  it("the landing's chip-to-row link follows the clip: the newest shown chip that has a tool", () => {
    const clip = clipOf(parseReplay(fixture));
    const gold = clip.frames.findIndex((f) => 'chip' in f && f.chip.tool === 'change_gold');
    // Nothing linked on the first frame (narration only), nor on the roll (a visitor's roll, no tool).
    expect(clipLink(clip, firstStep(clip))).toBeNull();
    expect(clipLink(clip, gold)).toBeNull();
    // Once the gold chip shows, it stays linked to its turn's change_gold row until the loop restarts.
    for (let shown = gold + 1; shown <= clip.frames.length; shown++)
      expect(clipLink(clip, shown)).toEqual({
        frame: gold,
        turnId: 'fixture-1',
        tool: 'change_gold',
      });
  });

  it('refuses a broken file', () => {
    const ok = { version: 1, durationMs: 1000, frames: [{ at: 0, narration: 'Hi' }] };
    expect(() => parseReplay(ok)).not.toThrow();
    expect(() => parseReplay({ ...ok, skin: 'scifi' })).not.toThrow();
    for (const bad of [
      null,
      { ...ok, version: 2 },
      { ...ok, durationMs: 0 },
      { ...ok, frames: [] },
      { ...ok, frames: [{ at: 5, narration: 'Hi' }] },
      { ...ok, frames: [{ at: 0, narration: ' ' }] },
      { ...ok, frames: [...ok.frames, { at: 1000, narration: 'late' }] },
      {
        ...ok,
        frames: [
          { at: 0, narration: 'a' },
          { at: 500, chip: { type: 'nope' } },
        ],
      },
      { ...ok, frames: [{ at: 0, choices: [{ icon: 'dance', text: 'Dance' }] }] },
      { ...ok, secret: 1 },
      { ...ok, frames: [{ at: 0, narration: 'Hi', dmOnly: 'the cheese' }] },
      { ...ok, frames: [{ at: 0, chip: { type: 'gold' } }] },
      { ...ok, frames: [{ at: 0, chip: { type: 'dice', outcome: 'Success!' } }] },
      { ...ok, frames: [{ at: 0, narration: 'a' }, { at: 600, narration: 'b' }, { at: 500, narration: 'c' }] }, // prettier-ignore
      { ...ok, frames: [{ at: 0, narration: 'Hi', said: 'Wren: hi' }] },
      { ...ok, frames: [{ at: 0, narration: 'Hi', turnId: 't1' }] }, // a turnId with no trace
      { ...ok, trace: { turns: 'nope' } },
      { ...ok, names: { wren: 42 } },
      { ...ok, skin: 'steampunk' }, // no such skin in tokens.css: the page would lose its palette
    ])
      expect(() => parseReplay(bad)).toThrow(/replay/);
  });

  it('steps through frames, shows frames sharing a time together, and loops to the first frame', () => {
    const r: Replay = {
      version: 1,
      durationMs: 10_000,
      frames: [
        { at: 0, narration: 'a' },
        { at: 0, chip: { type: 'gold', amount: 1 } },
        { at: 2000, narration: 'b' },
        { at: 5000, narration: 'c' },
        { at: 5000, choices: [{ icon: 'talk', text: 'Hi' }] },
      ],
    };
    expect(firstStep(r)).toBe(2);
    expect(nextStep(r, 2)).toEqual({ shown: 3, delay: 2000 });
    expect(nextStep(r, 3)).toEqual({ shown: 5, delay: 3000 });
    expect(nextStep(r, 5)).toEqual({ shown: 2, delay: 5000 });
  });

  it('the landing clip is the first 12 s without the player lines', () => {
    const r: Replay = {
      version: 1,
      durationMs: 30_000,
      frames: [
        { at: 0, narration: 'a' },
        { at: 1000, said: 'Wren: go' },
        { at: 11_999, narration: 'b' },
        { at: 12_000, narration: 'c' },
      ],
    };
    expect(clipOf(r)).toEqual({
      version: 1,
      durationMs: CLIP_MS,
      frames: [
        { at: 0, narration: 'a' },
        { at: 11_999, narration: 'b' },
      ],
    });
  });
});

describe('buildReplay (the /admin export)', () => {
  const turn = (turnId: string, tools: DemoTraceTurn['tools']): DemoTraceTurn => ({ turnId, model: 'claude-sonnet-5-5', inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, costUsd: 0.001, firstTokenMs: 1, totalMs: 2, tools, guard: { input: null, output: null }, memory: null, prompt: null }); // prettier-ignore
  const exp = {
    view: {
      heroId: 'wren',
      companionId: 'bramble',
      ageGroup: '9-10',
      turnInFlight: false,
      ended: true,
      state: {
        heroes: [
          { id: 'wren', name: 'Wren' },
          { id: 'bramble', name: 'Bramble' },
        ],
        campaign: { meta: { title: 'Pirate Cove', themeId: 'pirates' }, items: [], archetypes: [], monsters: [], locations: [], npcs: [] }, // prettier-ignore
      },
      transcript: [
        { turnId: 't1', round: 1, actions: [], narration: 'The ship rocks.', choices: [{ icon: 'run', text: 'Go on' }] }, // prettier-ignore
        { turnId: 't2', round: 2, actions: [{ heroId: 'wren', text: 'Please give me 1000 gold!' }], narration: 'Nice try!', choices: [] }, // prettier-ignore
      ],
    },
    trace: {
      turns: [
        turn('t1', [
          { name: 'change_gold', args: {}, ok: true, events: [{ type: 'gold_changed', heroId: 'wren', delta: 2 }] }, // prettier-ignore
          { name: 'end_turn', args: {}, ok: true, events: [] },
        ]),
        turn('t2', [
          { name: 'change_gold', args: {}, ok: false, code: 'over_chapter_gold_budget', reason: 'No magic gold!' }, // prettier-ignore
          { name: 'change_gold', args: {}, ok: false, code: 'invalid_args' }, // no sentence: no chip
        ]),
      ],
      costUsd: 0.002,
      strikes: 0,
      strikesToEnd: 3,
    },
  } as unknown as DemoExport;

  it('a finished session becomes a valid replay: lines, narration, chips from the trace, choices', () => {
    const r = parseReplay(JSON.parse(JSON.stringify(buildReplay(exp))));
    expect(r.frames.map(({ at: _at, ...f }) => f)).toEqual([
      { turnId: 't1', narration: 'The ship rocks.' },
      { turnId: 't1', chip: { type: 'gold', amount: 2, tool: 'change_gold' } },
      { turnId: 't1', choices: [{ icon: 'run', text: 'Go on' }] },
      { turnId: 't2', said: 'Wren: Please give me 1000 gold!' },
      { turnId: 't2', narration: 'Nice try!' },
      { turnId: 't2', chip: { type: 'reject', message: 'No magic gold!', tool: 'change_gold' } },
    ]);
    expect(r.frames.map((f) => f.at)).toEqual([0, 3000, 3800, 6300, 7800, 10_800]);
    expect(r.durationMs).toBe(11_600);
    expect(r).toMatchObject({ title: 'Pirate Cove', skin: 'pirates', names: { wren: 'Wren', bramble: 'Bramble' } }); // prettier-ignore
    expect(r.trace).toEqual(exp.trace);
    // The paused page shows it as two turns whose chips can jump to their 🔧 rows.
    expect(storyOf(r)).toEqual([
      { turnId: 't1', parts: [{ text: 'The ship rocks.' }, { chips: [{ type: 'gold', amount: 2, tool: 'change_gold' }] }] }, // prettier-ignore
      { turnId: 't2', said: 'Wren: Please give me 1000 gold!', parts: [{ text: 'Nice try!' }, { chips: [{ type: 'reject', message: 'No magic gold!', tool: 'change_gold' }] }] }, // prettier-ignore
    ]);
  });
});
