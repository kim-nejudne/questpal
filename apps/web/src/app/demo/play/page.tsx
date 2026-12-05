// `/demo/play` (spec §4.2 step 4, §4.8; DESIGN.md "/demo/play Solo layout").
import type { Metadata } from 'next';
import { DemoPlay } from './demo-play';
import './play.css';

export const metadata: Metadata = { title: 'Adventure · QuestPal' };

export default function PlayPage() {
  return (
    <main className="play-page">
      <DemoPlay />
    </main>
  );
}
