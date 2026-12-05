'use client';
// The paused page's body: when the demo returns (from `GET /api/demo/status`), then the recorded
// session in the solo layout, read-only: header with 🔧, the story, and links where the controls go.
import type { DemoStatus } from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../components/button';
import { storyOf, type Replay } from '../../../lib/replay';
import { skinOf, useSkin } from '../skin';
import { Story, type ChipTarget } from '../play/story';
import { UnderTheHood, type PanelSize } from '../play/under-the-hood';

const GITHUB = 'https://github.com/kim-nejudne/questpal';
const RETURNS: Record<Extract<DemoStatus, { open: false }>['returns'], string> = {
  tomorrow: 'It will be back tomorrow!',
  next_month: 'It will be back next month!',
  soon: 'It will be back soon!',
};

/** What the status line says; null while loading. */
export function returnsText(s: DemoStatus | null): string | null {
  if (!s) return null;
  return s.open
    ? 'Good news: the demo is awake again!'
    : `The demo is resting. ${RETURNS[s.returns]}`;
}

export function PausedView({ replay }: { replay: Replay }) {
  const [status, setStatus] = useState<DemoStatus | null>(null);
  const [panel, setPanel] = useState<PanelSize | null>(null);
  const [target, setTarget] = useState<ChipTarget | null>(null);
  const wrench = useRef<HTMLButtonElement>(null);
  const turns = useMemo(() => storyOf(replay), [replay]);
  useSkin(replay.skin ? skinOf(replay.skin) : null);

  useEffect(() => {
    fetch('/api/demo/status', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<DemoStatus>) : Promise.reject()))
      .catch((): DemoStatus => ({ open: false, returns: 'soon' }))
      .then(setStatus);
    // A replay is read from its start, not followed to its end like a live story.
    document.querySelector('.paused-page .story')?.scrollTo({ top: 0 });
  }, []);

  return (
    <>
      <div className="play">
        <h1 className="demo-title">The dragon is napping</h1>
        <p className="paused-when" role="status">
          {returnsText(status)}
        </p>
        {status?.open && (
          <Link className="btn btn-primary" href="/demo">
            Play the demo
          </Link>
        )}
        <p>Meanwhile, read a recorded adventure and see what happened under the hood.</p>
        <header className="play-header">
          <h2 className="play-title">{replay.title ?? 'A recorded adventure'}</h2>
          {replay.trace && (
            <Button
              ref={wrench}
              variant="icon"
              icon="wrench"
              aria-label="Under the hood"
              aria-pressed={panel !== null}
              onClick={() => {
                setTarget(null);
                setPanel(panel ? null : 'peek');
              }}
            />
          )}
        </header>
        <Story
          turns={turns}
          live={null}
          waitingText=""
          reducedMotion
          onChip={panel ? setTarget : undefined}
        />
        <nav className="demo-links" aria-label="More QuestPal">
          <Link href="/">Back to QuestPal</Link>
          <a href={GITHUB}>GitHub</a>
          <a href="/lab">/lab</a>
          <a href="/workshop">Campaign Workshop</a>
        </nav>
      </div>
      {panel && replay.trace && (
        <UnderTheHood
          size={panel}
          onSize={setPanel}
          onClose={() => {
            setPanel(null);
            wrench.current?.focus();
          }}
          recorded={replay.trace}
          names={replay.names ?? {}}
          target={target}
        />
      )}
    </>
  );
}
