// `/family/kids/:id` (spec §4.1): one kid's profile. The API answers only for the parent's own kids.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../../components/panel';
import { KidEditor } from './kid-editor';
import '../../../login/login.css';
import '../../family.css';

export const metadata: Metadata = { title: 'Kid profile · QuestPal', robots: { index: false } };

export default async function KidPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="account-page family-page">
      <Ornament />
      <h1>Kid profile</h1>
      <KidEditor id={id} />
      <Link href="/family">Back to your family</Link>
    </main>
  );
}
