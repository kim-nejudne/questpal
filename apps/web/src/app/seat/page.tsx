// `/seat`, the player device (spec §4.1, §4.6, F60): a kid's phone or tablet after joining a table.
import type { Metadata } from 'next';
import { SeatScreen } from './seat-screen';
import '../demo/demo.css';
import '../join/join.css';
import './seat.css';

export const metadata: Metadata = { title: 'My seat · QuestPal', robots: { index: false } };

export default function SeatPage() {
  return (
    <main>
      <SeatScreen />
    </main>
  );
}
