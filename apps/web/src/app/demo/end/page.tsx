// `/demo/end`: where a finished demo adventure goes (spec §4.2 step 6).
// shortcut: a title and links only; F30 builds the recap, the stats and the 3-a-day message.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament, Panel } from '../../../components/panel';
import '../demo.css';

export const metadata: Metadata = { title: 'The End · QuestPal' };

export default function EndPage() {
  return (
    <main className="demo-page">
      <Ornament />
      <h1 className="demo-title">The End</h1>
      <Panel>
        <p>What an adventure! Thank you for playing.</p>
      </Panel>
      <Link className="btn btn-primary btn-xl" href="/demo">
        Play another
      </Link>
      <nav className="demo-links" aria-label="More QuestPal">
        <Link href="/">Back to QuestPal</Link>
        <a href="/lab">/lab</a>
        <a href="/workshop">Campaign Workshop</a>
      </nav>
    </main>
  );
}
