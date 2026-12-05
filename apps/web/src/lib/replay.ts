// A recorded demo session as the landing clip (and later /demo/paused) replays it (spec §4.1,
// DECISIONS 48): what the play components showed, and when. Until Kim records one (A10),
// public/replays/demo.json is a scripted fixture. The file ships to every visitor: a recorded session
// must be exported from projected, output-checked turns only (F35), never from raw DM data.
import type { TurnChoice } from '@questpal/shared';
import { chipText, type EventChipProps } from '../components/event-chip';
import { CHOICE_ICON } from '../components/icon';

export type ReplayFrame = { at: number } & (
  { narration: string } | { chip: EventChipProps } | { choices: TurnChoice[] }
);

export type Replay = { version: 1; durationMs: number; frames: ReplayFrame[] };

const CHIP_TYPES = ['hp', 'gold', 'token', 'item', 'dice', 'move', 'map', 'reject'];
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/** Checks a replay file's shape: frames in time order from 0, all inside the loop. Throws if not. */
export function parseReplay(json: unknown): Replay {
  const r = json as Replay;
  const fail = (why: string): never => {
    throw new Error(`replay: ${why}`);
  };
  if (r?.version !== 1) fail('version must be 1');
  if (Object.keys(r).some((k) => !['version', 'durationMs', 'frames'].includes(k)))
    fail('unknown key');
  if (!Number.isInteger(r.durationMs) || r.durationMs <= 0) fail('durationMs');
  if (!Array.isArray(r.frames) || r.frames[0]?.at !== 0) fail('the first frame must be at 0');
  r.frames.forEach((f, i) => {
    if (!Number.isInteger(f.at) || f.at < (r.frames[i - 1]?.at ?? 0) || f.at >= r.durationMs)
      fail(`frame ${i}: at must rise and stay under durationMs`);
    if (Object.keys(f).length !== 2) fail(`frame ${i}: exactly one of narration, chip or choices`);
    const ok =
      'narration' in f
        ? text(f.narration)
        : 'chip' in f
          ? CHIP_TYPES.includes(f.chip?.type) && !/undefined|NaN/.test(chipText(f.chip))
          : 'choices' in f &&
            Array.isArray(f.choices) &&
            f.choices.every((c) => text(c.text) && Object.hasOwn(CHOICE_ICON, c.icon));
    if (!ok) fail(`frame ${i}: needs narration, a known chip or choices`);
  });
  return r;
}

/** How many frames show at time 0: the clip's first (and reduced-motion) frame. */
export function firstStep(r: Replay): number {
  return r.frames.filter((f) => f.at === 0).length;
}

/** After `shown` frames are visible: how long to wait, and how many show next (looping to the start). */
export function nextStep(r: Replay, shown: number): { shown: number; delay: number } {
  const prevAt = r.frames[shown - 1]!.at;
  if (shown >= r.frames.length) return { shown: firstStep(r), delay: r.durationMs - prevAt };
  const at = r.frames[shown]!.at;
  let next = shown;
  while (next < r.frames.length && r.frames[next]!.at === at) next++;
  return { shown: next, delay: at - prevAt };
}
