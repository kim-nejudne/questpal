'use client';
// `/demo/end` (spec §4.2 step 6, DESIGN.md "End card"): the recap, the session's numbers in the
// inspector register, Play another (or the 3-a-day message) and links.
import {
  DAILY_LIMIT_MESSAGE,
  SNACK_BREAK,
  skinFor,
  ThemeId,
  type DemoEndView,
} from '@questpal/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/button';
import { Icon } from '../../../components/icon';
import { Ornament, Panel } from '../../../components/panel';
import { demoApi, isPaused, PAUSED_PATH } from '../../../lib/demo-api';
import { skinOf, useSkin } from '../skin';

const GITHUB = 'https://github.com/kim-nejudne/questpal';

/** The ledger's dollars as the 🔧 panel shows them: `$0.142`. */
export const usd = (n: number) => `$${n.toFixed(3)}`;

export function EndCard() {
  const router = useRouter();
  const [end, setEnd] = useState<DemoEndView | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    () =>
      demoApi('end')
        .then((r) => {
          if (r.status === 404) router.replace('/demo');
          else if (r.status === 409)
            router.replace('/demo/play'); // still playing
          else if (isPaused(r)) router.replace(PAUSED_PATH);
          else if (r.status === 200) setEnd(r.body as DemoEndView);
          else setFailed(true);
        })
        .catch(() => setFailed(true)),
    [router],
  );
  useEffect(() => void load(), [load]);

  const theme = end && ThemeId.safeParse(end.themeId);
  useSkin(theme ? (theme.success ? skinOf(skinFor(theme.data)) : 'fantasy') : null);

  return (
    <>
      <Ornament />
      <header className="demo-heading">
        {end && <span className="demo-kicker">{end.title}</span>}
        <h1 className="demo-title">The End</h1>
      </header>
      {failed ? (
        <Panel className="demo-status" role="alert">
          <p>
            <Icon name="raised-hand" /> {SNACK_BREAK}.
          </p>
          <Button
            onClick={() => {
              setFailed(false);
              void load();
            }}
          >
            Try again
          </Button>
        </Panel>
      ) : !end ? (
        <p className="demo-status" role="status">
          Counting up your adventure…
        </p>
      ) : (
        <EndBody end={end} />
      )}
      <nav className="demo-links" aria-label="More QuestPal">
        <Link href="/">Back to QuestPal</Link>
        <a href="/lab">/lab</a>
        <a href="/workshop">Campaign Workshop</a>
        <a href={GITHUB}>GitHub</a>
      </nav>
    </>
  );
}

export function EndBody({ end }: { end: DemoEndView }) {
  const { stats } = end;
  return (
    <>
      <Panel>
        {/* Built by the API from engine state (no model text); a text node all the same. */}
        <p className="end-recap">{end.recap}</p>
      </Panel>
      <section className="insp end-stats" aria-labelledby="end-stats">
        <h2 id="end-stats" className="label">
          Under the hood
        </h2>
        <dl>
          <div>
            <dt className="label">Turns</dt>
            <dd>{stats.turns}</dd>
          </div>
          <div>
            <dt className="label">Tool calls</dt>
            <dd>{stats.toolCalls}</dd>
          </div>
          <div>
            <dt className="label">Rejections</dt>
            <dd className={stats.rejections ? 'rej' : undefined}>{stats.rejections}</dd>
          </div>
          <div>
            <dt className="label">Cost</dt>
            <dd>{usd(stats.costUsd)}</dd>
          </div>
        </dl>
      </section>
      {end.playsLeft > 0 ? (
        <Link className="btn btn-primary btn-xl" href="/demo">
          <Icon name="swords" /> Play another
        </Link>
      ) : (
        <DailyLimit />
      )}
    </>
  );
}

/**
 * What Play another and Start adventure become after 3 sessions today (§4.2). On the hero pick it
 * replaces the focused Start button, so it takes focus and brings the links the page lacks.
 */
export function DailyLimit({ onHeroPick = false }: { onHeroPick?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (onHeroPick) ref.current?.focus();
  }, [onHeroPick]);
  return (
    <div ref={ref} className="panel end-limit" role="status" tabIndex={onHeroPick ? -1 : undefined}>
      <p>{DAILY_LIMIT_MESSAGE}</p>
      {onHeroPick && (
        <nav className="demo-links" aria-label="See how it’s built">
          <a href="/lab">/lab</a>
          <a href="/workshop">Campaign Workshop</a>
        </nav>
      )}
    </div>
  );
}
