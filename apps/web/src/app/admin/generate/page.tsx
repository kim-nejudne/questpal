// `/admin/generate` (spec §7.7, §9.1): Kim generates library one-shots on the reserve key, watches the
// pipeline step by step, reads the result with every spoiler, approves it and exports its JSON.
import type { Metadata } from 'next';
import Link from 'next/link';
import { GeneratePanel } from './generate-panel';
import '../../login/login.css';
import '../admin.css';

export const metadata: Metadata = {
  title: 'Generate · Admin · QuestPal',
  robots: { index: false },
};

export default function AdminGeneratePage() {
  return (
    <main className="account-page admin-page">
      <h1>Generate a one-shot</h1>
      <GeneratePanel />
      <Link href="/admin">Back to admin</Link>
    </main>
  );
}
