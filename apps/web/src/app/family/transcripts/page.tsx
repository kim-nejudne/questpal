// `/family/transcripts` (spec §10.2, F76): the family's adventures; with `?playthrough=<id>`, one
// adventure's sessions with recaps, transcript and safety flags, its export and its delete.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { TranscriptsPanel, TranscriptView } from './transcripts-panel';
import '../../login/login.css';
import '../family.css';

export const metadata: Metadata = { title: 'Transcripts · QuestPal', robots: { index: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function TranscriptsPage({
  searchParams,
}: {
  searchParams: Promise<{ playthrough?: string | string[] }>;
}) {
  const { playthrough } = await searchParams;
  const id = typeof playthrough === 'string' && UUID.test(playthrough) ? playthrough : null;
  return (
    <main className="account-page family-page">
      <Ornament />
      <h1>{id ? 'Adventure transcript' : 'Transcripts'}</h1>
      {id ? <TranscriptView id={id} /> : <TranscriptsPanel />}
      {id && <Link href="/family/transcripts">All transcripts</Link>}
      <Link href="/family">Back to your family</Link>
    </main>
  );
}
