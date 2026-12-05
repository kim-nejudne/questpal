// `/demo/paused`: where a paused or capped demo sends visitors (spec §4.2 step 7).
// shortcut: text and links only; F38 adds when the demo returns and the recorded replay.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament, Panel } from '../../../components/panel';
import '../demo.css';

export const metadata: Metadata = { title: 'The dragon is napping · QuestPal' };

export default function PausedPage() {
  return (
    <main className="demo-page">
      <Ornament />
      <h1 className="demo-title">The dragon is napping</h1>
      <Panel>
        <p>The demo is resting right now. Please come back soon!</p>
      </Panel>
      <nav className="demo-links" aria-label="More QuestPal">
        <Link href="/">Back to QuestPal</Link>
        <a href="/lab">/lab</a>
        <a href="/workshop">Campaign Workshop</a>
      </nav>
    </main>
  );
}
