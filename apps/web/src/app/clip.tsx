'use client';
// ② "See it play" (DESIGN.md "Clip" and "Trace card", spec §4.1): the clip replays a recorded demo
// session with the play components, muted and looping, beside the same turns' 🔧 trace (≥1024 px; a
// disclosure under the clip below that). The server renders the paused first frame; the browser plays
// unless the visitor prefers reduced motion. Pause always returns to the first frame (WCAG 2.2.2).
import type { DemoTraceView } from '@questpal/shared';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '../components/button';
import { EventChip } from '../components/event-chip';
import { CHOICE_ICON, Icon } from '../components/icon';
import { Ornament, Panel } from '../components/panel';
import { clipLink, firstStep, nextStep, type Replay, type ReplayFrame } from '../lib/replay';
import { currentTurn, TraceCard } from './trace-card';

const REDUCE = '(prefers-reduced-motion: reduce)';
const subscribe = (onChange: () => void) => {
  const mq = matchMedia(REDUCE);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
};

function Frame({ frame }: { frame: ReplayFrame }) {
  if ('narration' in frame) return <p>{frame.narration}</p>;
  if ('chip' in frame) return <EventChip {...frame.chip} />;
  if ('said' in frame) return null; // clipOf leaves the player's lines out
  return (
    <div className="row">
      {frame.choices.map((c) => (
        <Button key={c.text} size="sm" icon={CHOICE_ICON[c.icon]}>
          {c.text}
        </Button>
      ))}
    </div>
  );
}

type Props = {
  /** The landing's part of the file (`clipOf`). */
  replay: Replay;
  title: string;
  trace: DemoTraceView;
  names: Record<string, string>;
};

export function SeeItPlay({ replay, title, trace, names }: Props) {
  const [shown, setShown] = useState(() => firstStep(replay));
  const reduce = useSyncExternalStore(
    subscribe,
    () => matchMedia(REDUCE).matches,
    () => true,
  );
  const [choice, setChoice] = useState<boolean | null>(null);
  const playing = choice ?? !reduce;
  const [traceOpen, setTraceOpen] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const next = nextStep(replay, shown);
    const id = setTimeout(() => setShown(next.shown), next.delay);
    return () => clearTimeout(id);
  }, [playing, shown, replay]);

  const toggle = () => {
    if (playing) setShown(firstStep(replay)); // paused shows the first frame only
    setChoice(!playing);
  };
  const link = clipLink(replay, shown);
  const turn = currentTurn(trace, link);
  const tools = turn ? turn.tools.filter((c) => c.name !== 'end_turn').length : 0; // as its turn card counts
  const seconds = Math.round(replay.durationMs / 1000);

  return (
    <section className="lsec see" aria-labelledby="see-title">
      <p className="eyebrow">See it play</p>
      <h2 id="see-title">Watch a turn, then read its trace.</h2>
      <p className="lede">
        The clip replays a demo session with the game’s own components. Beside it is the{' '}
        <Icon name="wrench" label="wrench" /> panel’s trace for the same turns: tokens, cost, every
        tool call and the guard’s verdict.
      </p>
      <div className="see-grid">
        <Panel className="clip" data-playing={playing}>
          <div className="clip-head">
            <h3>{title}</h3>
            <span className="clip-pill">Replay · demo</span>
          </div>
          <Ornament className="clip-ornament" />
          {/* Every frame is laid out from the start (later ones hidden), so the clip never changes
              height. The replayed buttons aren't real: inert, and described by the figure's label. */}
          <div
            className="clip-frames"
            role="img"
            aria-label="A short replay of the demo: the Dungeon Master tells the story, dice and gold appear as chips, and the player gets choices"
          >
            <div inert>
              {replay.frames.map((f, i) => (
                <div
                  key={i}
                  className="clip-frame"
                  data-shown={i < shown}
                  data-linked={i === link?.frame || undefined}
                >
                  <Frame frame={f} />
                </div>
              ))}
            </div>
          </div>
          <div className="clip-foot">
            <p className="clip-caption">
              {playing
                ? `Demo replay · ${seconds} s loop, muted`
                : 'Paused · first frame · press Play to replay'}
            </p>
            <button
              type="button"
              className="clip-toggle"
              aria-label="Pause the clip"
              aria-pressed={!playing}
              onClick={toggle}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                {playing ? (
                  <path d="M4 3h3.5v12H4zM10.5 3H14v12h-3.5z" />
                ) : (
                  <path d="M4 2.5v13l11-6.5z" />
                )}
              </svg>
            </button>
          </div>
        </Panel>
        <button
          type="button"
          className="trace-toggle"
          aria-expanded={traceOpen}
          aria-controls="see-trace"
          onClick={() => setTraceOpen(!traceOpen)}
        >
          <span>
            <Icon name="wrench" /> Show this turn’s trace
          </span>
          <span className="trace-count">
            {tools} {tools === 1 ? 'tool' : 'tools'} ▾
          </span>
        </button>
        <div className="trace-wrap" data-open={traceOpen}>
          <TraceCard id="see-trace" trace={trace} names={names} link={link} />
        </div>
      </div>
    </section>
  );
}
