// `/family` (spec §4.1, §4.3): the parent dashboard. The API's FamilyGuard lets only a family's parent in.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '../../components/icon';
import { Ornament } from '../../components/panel';
import { FamilyPanel } from './family-panel';
import '../login/login.css';
import './family.css';

export const metadata: Metadata = { title: 'Your family · QuestPal', robots: { index: false } };

export default function FamilyPage() {
  return (
    <main className="account-page family-page">
      <Ornament />
      <h1>Your family</h1>
      <Link className="btn" href="/family/library">
        <Icon name="book" /> Family library
      </Link>
      <Link className="btn" href="/family/generate">
        <Icon name="sparkles" /> Make a campaign
      </Link>
      <Link className="btn" href="/family/transcripts">
        <Icon name="scroll" /> Transcripts
      </Link>
      <FamilyPanel />
      <Link href="/login">Account and log out</Link>
    </main>
  );
}
