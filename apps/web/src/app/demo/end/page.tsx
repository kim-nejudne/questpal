// `/demo/end`: where a finished demo adventure goes (spec §4.2 step 6).
import type { Metadata } from 'next';
import '../demo.css';
import { EndCard } from './end-card';

export const metadata: Metadata = { title: 'The End · QuestPal' };

export default function EndPage() {
  return (
    <main className="demo-page">
      <EndCard />
    </main>
  );
}
