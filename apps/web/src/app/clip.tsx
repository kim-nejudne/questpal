'use client';
// The landing clip (DESIGN.md "Clip", spec §4.1): replays a recorded demo session with the play
// components, muted and looping. It starts paused on its first frame (the server render), plays on
// mount unless the visitor prefers reduced motion, and can always be paused (WCAG 2.2.2).
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '../components/button';
import { EventChip } from '../components/event-chip';
import { CHOICE_ICON } from '../components/icon';
import { Panel } from '../components/panel';
import { firstStep, nextStep, type Replay, type ReplayFrame } from '../lib/replay';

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

export function Clip({ replay }: { replay: Replay }) {
  const [shown, setShown] = useState(() => firstStep(replay));
  // The server renders the paused first frame; the browser plays unless motion is reduced.
  const reduce = useSyncExternalStore(
    subscribe,
    () => matchMedia(REDUCE).matches,
    () => true,
  );
  const [choice, setChoice] = useState<boolean | null>(null);
  const playing = choice ?? !reduce;

  useEffect(() => {
    if (!playing) return;
    const next = nextStep(replay, shown);
    const id = setTimeout(() => setShown(next.shown), next.delay);
    return () => clearTimeout(id);
  }, [playing, shown, replay]);

  return (
    <Panel
      as="section"
      className="clip"
      data-playing={playing}
      aria-label="A short replay of the demo: the Dungeon Master tells the story, dice and gold appear as chips, and the player gets choices"
    >
      {/* Every frame is laid out from the start (later ones hidden), so the clip never changes height. */}
      <div className="clip-frames" inert>
        {replay.frames.map((f, i) => (
          <div key={i} className="clip-frame" data-shown={i < shown}>
            <Frame frame={f} />
          </div>
        ))}
      </div>
      <button
        type="button"
        className="clip-toggle"
        aria-label={playing ? 'Pause the clip' : 'Play the clip'}
        onClick={() => setChoice(!playing)}
      >
        <span aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 18 18">
            {playing ? (
              <path d="M4 3h3.5v12H4zM10.5 3H14v12h-3.5z" />
            ) : (
              <path d="M4 2.5v13l11-6.5z" />
            )}
          </svg>
        </span>
      </button>
      <p className="clip-caption">12 s of real play · loops, muted</p>
    </Panel>
  );
}
