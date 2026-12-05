// `/login/setup#<token>`: the create-admin CLI's one-time link (F36). The token stays in the
// fragment, so it never reaches a server or its logs.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../../components/panel';
import { SetupForm } from './setup-form';
import '../login.css';

export const metadata: Metadata = {
  title: 'Set your password · QuestPal',
  referrer: 'no-referrer',
  robots: { index: false },
};

export default function SetupPage() {
  return (
    <main className="account-page">
      <Ornament />
      <h1>Set your password</h1>
      <SetupForm />
      <Link href="/">Back to QuestPal</Link>
    </main>
  );
}
