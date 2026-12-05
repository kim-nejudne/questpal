// `/family/generate` (spec §4.4, F72): make a campaign from a few choices and follow its progress.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { FamilyGeneratePanel } from './generate-panel';
import '../../login/login.css';
import '../family.css';

export const metadata: Metadata = { title: 'Make a campaign · QuestPal', robots: { index: false } };

export default function FamilyGeneratePage() {
  return (
    <main className="account-page family-page">
      <Ornament />
      <h1>Make a campaign</h1>
      <FamilyGeneratePanel />
      <Link href="/family">Back to your family</Link>
    </main>
  );
}
