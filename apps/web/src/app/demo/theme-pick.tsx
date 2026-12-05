'use client';
import Link from 'next/link';
import { SNACK_BREAK } from '@questpal/shared';
import { Button } from '../../components/button';
import { Panel } from '../../components/panel';
import { skinOf } from './skin';
import { useOneShots } from './use-one-shots';

/** One full-width card per demo one-shot, each in its own skin (DESIGN.md). */
export function ThemePick() {
  const [oneShots, retry] = useOneShots();
  if (oneShots.state === 'loading')
    return (
      <p className="demo-status" role="status">
        Opening the adventure book…
      </p>
    );
  if (oneShots.state === 'error')
    return (
      <Panel className="demo-status" role="alert">
        <p>{SNACK_BREAK}.</p>
        <Button onClick={retry}>Try again</Button>
      </Panel>
    );
  if (!oneShots.cards.length)
    return (
      <Panel className="demo-status">
        <p>No adventures are ready yet. Come back soon!</p>
        <Link href="/">Back to QuestPal</Link>
      </Panel>
    );
  return (
    <ul className="demo-themes">
      {oneShots.cards.map((c) => (
        <li key={c.id}>
          <Link
            className="demo-theme"
            data-skin={skinOf(c.skin)}
            href={`/demo/heroes?oneShot=${encodeURIComponent(c.id)}`}
          >
            <span className="demo-theme-title">{c.title}</span>
            <span className="demo-theme-hook">{c.hook}</span>
            <span className="demo-theme-meta">~8 min</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
