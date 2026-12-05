// `/workshop` (spec §4.1, §7.7): how each library one-shot was generated, step by step, from the
// public `GET /api/workshop`. Player-safe summaries only (DECISIONS 72).
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../components/panel';
import { WorkshopPanel } from './workshop-panel';
import '../login/login.css';
import '../lab/lab.css';

export const metadata: Metadata = { title: 'Campaign Workshop · QuestPal' };

export default function WorkshopPage() {
  return (
    <main className="account-page lab-page">
      <Ornament />
      <h1>Campaign Workshop</h1>
      <p>
        How the library adventures were made: an idea check, an outline, the full campaign, code
        checks, a balance simulation with the real rules engine, repairs and a safety review. Each
        step&apos;s tokens, cost and time come straight from the server. No spoilers.
      </p>
      <WorkshopPanel />
      <a href="https://github.com/kim-nejudne/questpal/tree/main/apps/api/src/generation">
        The pipeline on GitHub
      </a>
      <Link href="/">Back to QuestPal</Link>
    </main>
  );
}
