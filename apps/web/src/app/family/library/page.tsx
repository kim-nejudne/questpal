// `/family/library` (spec §4.4, F55): pick a campaign, then Start new playthrough or Continue.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { LibraryPanel } from './library-panel';
import '../../login/login.css';
import '../family.css';

export const metadata: Metadata = { title: 'Family library · QuestPal', robots: { index: false } };

export default function LibraryPage() {
  return (
    <main className="account-page family-page">
      <Ornament />
      <h1>Family library</h1>
      <LibraryPanel />
      <Link href="/family/generate">Make a new campaign</Link>
      <Link href="/family">Back to your family</Link>
    </main>
  );
}
