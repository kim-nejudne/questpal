// `/family/generate` (spec §4.4, F72, F73): make a campaign from a few choices and follow its
// progress; with `?campaign=<id>`, the approval screen for one of the family's campaigns.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { ApprovalPanel } from './approval-panel';
import { FamilyGeneratePanel } from './generate-panel';
import '../../login/login.css';
import '../family.css';

export const metadata: Metadata = { title: 'Make a campaign · QuestPal', robots: { index: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FamilyGeneratePage({
  searchParams,
}: {
  searchParams: Promise<{ campaign?: string | string[] }>;
}) {
  const { campaign } = await searchParams;
  const id = typeof campaign === 'string' && UUID.test(campaign) ? campaign : null;
  return (
    <main className="account-page family-page">
      <Ornament />
      <h1>{id ? 'Look over your campaign' : 'Make a campaign'}</h1>
      {id ? <ApprovalPanel campaignId={id} /> : <FamilyGeneratePanel />}
      <Link href="/family">Back to your family</Link>
    </main>
  );
}
