// `/admin` (spec §9.5): Kim's phone-friendly page with the kill switches, spend against the caps,
// today's demo numbers and the database's health. The API's AdminGuard lets only an admin through.
import type { Metadata } from 'next';
import Link from 'next/link';
import { AdminPanel } from './admin-panel';
import '../login/login.css';
import './admin.css';

export const metadata: Metadata = { title: 'Admin · QuestPal', robots: { index: false } };

export default function AdminPage() {
  return (
    <main className="account-page admin-page">
      <h1>Admin</h1>
      <AdminPanel />
      <Link href="/admin/generate">Generate a one-shot</Link>
      <Link href="/login">Account and log out</Link>
    </main>
  );
}
