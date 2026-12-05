// `/join` (spec §4.5, F58): type the table's 4-letter code.
import type { Metadata } from 'next';
import { JoinScreen } from './join-screen';
import '../demo/demo.css';
import './join.css';

export const metadata: Metadata = { title: 'Join the table · QuestPal', robots: { index: false } };

export default function JoinPage() {
  return (
    <main className="demo-page join-page">
      <JoinScreen code="" />
    </main>
  );
}
