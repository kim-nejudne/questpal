import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chipText } from '../components/event-chip';
import { firstStep, nextStep, parseReplay, type Replay } from './replay';

const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../public/replays/demo.json'), 'utf8'),
) as unknown;

describe('replay', () => {
  it('the committed fixture parses and runs about 12 s with narration, chips and choices', () => {
    const r = parseReplay(fixture);
    expect(r.durationMs).toBeGreaterThanOrEqual(10_000);
    expect(r.durationMs).toBeLessThanOrEqual(14_000);
    expect(r.frames.some((f) => 'narration' in f)).toBe(true);
    expect(r.frames.some((f) => 'choices' in f)).toBe(true);
    for (const f of r.frames) if ('chip' in f) expect(chipText(f.chip)).not.toBe('');
  });

  it('refuses a broken file', () => {
    const ok = { version: 1, durationMs: 1000, frames: [{ at: 0, narration: 'Hi' }] };
    expect(() => parseReplay(ok)).not.toThrow();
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
});
