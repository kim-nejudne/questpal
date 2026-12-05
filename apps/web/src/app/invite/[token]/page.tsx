// `/invite/:token` (spec §4.3): a parent's single-use link from /admin. Setting email and password
// creates the family's first parent account, or joins the family as its second parent (F53).
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { InviteForm } from './invite-form';
import '../../login/login.css';

export const metadata: Metadata = {
  title: 'Join QuestPal',
  // The token is in the path: never send it on as a Referer.
  referrer: 'no-referrer',
  robots: { index: false },
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main className="account-page">
      <Ornament />
      <h1>Join QuestPal</h1>
      <InviteForm token={token} />
      <Link href="/">Back to QuestPal</Link>
    </main>
  );
}
