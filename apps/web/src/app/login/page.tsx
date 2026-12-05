// `/login` (spec §3): parent and admin sign-in. Invite-only; there is no sign-up.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../components/panel';
import { LoginForm } from './login-form';
import './login.css';

export const metadata: Metadata = { title: 'Family login · QuestPal' };

export default function LoginPage() {
  return (
    <main className="account-page">
      <Ornament />
      <h1>Family login</h1>
      <LoginForm />
      <Link href="/">Back to QuestPal</Link>
    </main>
  );
}
