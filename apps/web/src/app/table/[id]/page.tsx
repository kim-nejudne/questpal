// `/table/:id` (spec §4.5, F57): the parent opens a family playthrough on the table device. This is
// the lobby the join features need (code, seats, joins as they happen, Remove); F59 builds the TV
// screen from `mocks-src/table.html` over it.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { TableLobby } from './table-lobby';
import '../../login/login.css';
import '../../family/family.css';
import './table.css';

export const metadata: Metadata = { title: 'Table · QuestPal', robots: { index: false } };

export default async function TablePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="account-page family-page">
      <Ornament />
      <TableLobby playthroughId={id} />
      <Link href="/family/library">Back to the library</Link>
    </main>
  );
}
