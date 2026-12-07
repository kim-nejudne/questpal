// A recorded demo session as the landing clip and `/demo/paused` replay it (spec §4.1, DECISIONS 48
// and 60): what the play components showed, and when, plus the session's 🔧 traces. Until Kim records
// one (A10), public/replays/demo.json is a scripted fixture. The file ships to every visitor, so it is
// built only from projected, output-checked data: /admin's export of a finished session (`buildReplay`).
import {
  SKIN_IDS,
  skinFor,
  ThemeId,
  type DemoExport,
  type DemoTraceView,
  type SkinId,
  type TurnChoice,
} from '@questpal/shared';
import { chipFor } from '../app/demo/play/chips';
import type { Part, StoryChip, StoryTurn } from '../app/demo/play/story';
import { chipText } from '../components/event-chip';
import { CHOICE_ICON } from '../components/icon';

/** `turnId` ties a frame to its stored turn's trace; `said` is the player's line. */
export type ReplayFrame = { at: number; turnId?: string } & (
  { narration: string } | { said: string } | { chip: StoryChip } | { choices: TurnChoice[] }
);

export type Replay = {
  version: 1;
  durationMs: number;
  frames: ReplayFrame[];
  /** The adventure's title and skin, for `/demo/paused`'s solo layout. */
  title?: string;
  skin?: SkinId;
  /** Hero ids → names, for the 🔧 panel's args. */
  names?: Record<string, string>;
  /** The 🔧 panel's data, as `GET /api/demo/trace` gave it. */
  trace?: DemoTraceView;
};

/** The landing clip plays this much of the file (spec §4.1: ~12 s). */
export const CLIP_MS = 12_000;

const CHIP_TYPES = ['hp', 'gold', 'token', 'item', 'dice', 'move', 'map', 'reject'];
const TOP_KEYS = ['version', 'durationMs', 'frames', 'title', 'skin', 'names', 'trace'];
const CONTENT = ['narration', 'said', 'chip', 'choices'];
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/** Checks a replay file's shape: frames in time order from 0, all inside the loop. Throws if not. */
export function parseReplay(json: unknown): Replay {
  const r = json as Replay;
  const fail = (why: string): never => {
    throw new Error(`replay: ${why}`);
  };
  if (r?.version !== 1) fail('version must be 1');
  if (Object.keys(r).some((k) => !TOP_KEYS.includes(k))) fail('unknown key');
  if (!Number.isInteger(r.durationMs) || r.durationMs <= 0) fail('durationMs');
  if (!Array.isArray(r.frames) || r.frames[0]?.at !== 0) fail('the first frame must be at 0');
  if (r.skin !== undefined && !SKIN_IDS.includes(r.skin)) fail('skin');
  if (r.trace !== undefined && !Array.isArray(r.trace?.turns)) fail('trace.turns');
  if (r.names !== undefined && !Object.values(r.names ?? 0).every(text)) fail('names');
  const traced = new Set(r.trace?.turns.map((t) => t.turnId));
  r.frames.forEach((f, i) => {
    if (!Number.isInteger(f.at) || f.at < (r.frames[i - 1]?.at ?? 0) || f.at >= r.durationMs)
      fail(`frame ${i}: at must rise and stay under durationMs`);
    const keys = Object.keys(f).filter((k) => k !== 'at' && k !== 'turnId');
    if (keys.length !== 1 || !CONTENT.includes(keys[0]!))
      fail(`frame ${i}: exactly one of narration, said, chip or choices`);
    if (f.turnId !== undefined && !traced.has(f.turnId)) fail(`frame ${i}: turnId not in trace`);
    const ok =
      'narration' in f
        ? text(f.narration)
        : 'said' in f
          ? text(f.said)
          : 'chip' in f
            ? CHIP_TYPES.includes(f.chip?.type) && !/undefined|NaN/.test(chipText(f.chip))
            : Array.isArray(f.choices) &&
              f.choices.every((c) => text(c.text) && Object.hasOwn(CHOICE_ICON, c.icon));
    if (!ok) fail(`frame ${i}: needs narration, said, a known chip or choices`);
  });
  return r;
}

/** The landing clip: the first CLIP_MS, without the player's lines (spec §4.1: narration, chips, buttons). */
export function clipOf(r: Replay): Replay {
  const durationMs = Math.min(r.durationMs, CLIP_MS);
  return { version: 1, durationMs, frames: r.frames.filter((f) => f.at < durationMs && !('said' in f)) }; // prettier-ignore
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

/**
 * `/demo/paused`'s story: the frames as Story turns (choices are controls, not story). A new turn
 * starts at a new `turnId`, or, in a file without them, at a line said or a second narration.
 */
export function storyOf(r: Replay): StoryTurn[] {
  const out: StoryTurn[] = [];
  for (const f of r.frames) {
    if ('choices' in f) continue;
    let cur = out.at(-1);
    const fresh =
      !cur ||
      f.turnId !== cur.turnId ||
      ('said' in f && cur.parts.length > 0) ||
      ('narration' in f && cur.parts.some((p) => 'text' in p));
    if (fresh) out.push((cur = { parts: [], ...(f.turnId && { turnId: f.turnId }) }));
    if ('said' in f) cur!.said = f.said;
    else
      cur!.parts = add(cur!.parts, 'narration' in f ? { text: f.narration } : { chips: [f.chip] });
  }
  return out;
}

/** Chips that follow chips share one row, as on the play screen. */
function add(parts: Part[], part: Part): Part[] {
  const last = parts.at(-1);
  if (last && 'chips' in last && 'chips' in part)
    return [...parts.slice(0, -1), { chips: [...last.chips, ...part.chips] }];
  return [...parts, part];
}

/** How long each kind of frame stays before the next, in the exported file. */
const PACE = { said: 1500, narration: 3000, chip: 800, choices: 2500 };

/**
 * /admin's export (§9.5): a finished session as a replay file. Per stored turn: the player's line,
 * the narration, then its chips (stored turns don't keep where in the text a tool landed), then its
 * choices. Chips come from the trace's projected events, named from the final state as on the play screen.
 */
export function buildReplay({ view, trace }: DemoExport): Replay {
  const names = Object.fromEntries(view.state.heroes.map((h) => [h.id, h.name]));
  const calls = new Map(trace.turns.map((t) => [t.turnId, t.tools]));
  const frames: ReplayFrame[] = [];
  let at = 0;
  const push = (kind: keyof typeof PACE, turnId: string, content: object) => {
    frames.push({ at, turnId, ...content } as ReplayFrame);
    at += PACE[kind];
  };
  for (const t of view.transcript) {
    const said = t.actions.map((a) => `${names[a.heroId] ?? 'You'}: ${a.text}`).join(' ');
    if (said) push('said', t.turnId, { said });
    if (t.narration.trim()) push('narration', t.turnId, { narration: t.narration });
    for (const call of calls.get(t.turnId) ?? []) {
      if (!call.ok) {
        if (call.reason) push('chip', t.turnId, { chip: { type: 'reject', message: call.reason, tool: call.name } }); // prettier-ignore
        continue;
      }
      for (const event of call.events ?? []) {
        const chip = chipFor(
          { type: 'tool_event', tool: call.name, event },
          view.state,
          view.heroId,
        );
        if (chip) push('chip', t.turnId, { chip: { ...chip, tool: call.name } });
      }
    }
    if (t.choices.length) push('choices', t.turnId, { choices: t.choices });
  }
  const { title, themeId } = view.state.campaign.meta;
  const theme = ThemeId.safeParse(themeId);
  return {
    version: 1,
    durationMs: Math.max(at, 1),
    frames,
    title,
    skin: theme.success ? skinFor(theme.data) : 'fantasy',
    names,
    trace,
  };
}

/**
 * The landing's chip-to-row link (DESIGN.md "Trace card"): with `shown` frames visible, the newest
 * chip that came from a tool call, or null (none yet, or only a visitor's roll).
 */
export function clipLink(
  r: Replay,
  shown: number,
): { frame: number; turnId: string; tool: string } | null {
  for (let i = Math.min(shown, r.frames.length) - 1; i >= 0; i--) {
    const f = r.frames[i]!;
    if ('chip' in f && f.chip.tool && f.turnId) return { frame: i, turnId: f.turnId, tool: f.chip.tool }; // prettier-ignore
  }
  return null;
}
