// `/lab` (spec §4.1, §8): eval scores against their thresholds, score history per prompt version,
// spend per category (totals) and the live cache hit rate, from the public `GET /api/lab`.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../components/panel';
import { LabPanel } from './lab-panel';
import '../login/login.css';
import './lab.css';

export const metadata: Metadata = { title: 'Lab · QuestPal' };

export default function LabPage() {
  return (
    <main className="account-page lab-page">
      <Ornament />
      <h1>Lab</h1>
      <p>
        How QuestPal is measured: every prompt is scored by automated evals, every dollar counts
        against a hard cap, and the numbers below come straight from the server.
      </p>
      <LabPanel />
      <a href="https://github.com/kim-nejudne/questpal/tree/main/evals">The evals on GitHub</a>
      <Link href="/">Back to QuestPal</Link>
    </main>
  );
}
