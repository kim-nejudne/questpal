// `/table/:id`, the TV table screen (spec §4.6, §4.8, §2.3; F59): the parent opens a family
// playthrough on the table device (a laptop on HDMI or a cast tab), and the family plays around it.
import type { Metadata } from 'next';
import { TableScreen } from './table-screen';
import '../../login/login.css';
import '../../family/family.css';
import './table.css';

export const metadata: Metadata = { title: 'Table · QuestPal', robots: { index: false } };

export default async function TablePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TableScreen playthroughId={id} />;
}
