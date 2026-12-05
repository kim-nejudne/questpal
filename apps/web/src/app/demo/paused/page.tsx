// `/demo/paused` (spec §4.1, §9.5; DESIGN.md "/demo/paused"): where a paused, capped or out demo sends
// visitors. The recorded replay is parsed at build, so a broken file fails `next build`.
import type { Metadata } from 'next';
import demo from '../../../../public/replays/demo.json';
import { parseReplay } from '../../../lib/replay';
import '../demo.css';
import '../play/play.css';
import { PausedView } from './paused-view';

export const metadata: Metadata = { title: 'The dragon is napping · QuestPal' };

const replay = parseReplay(demo);

export default function PausedPage() {
  return (
    <main className="play-page paused-page">
      <PausedView replay={replay} />
    </main>
  );
}
