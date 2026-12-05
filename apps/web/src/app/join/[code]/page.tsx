// `/join/:code` (spec §4.5, F58): the typed code's link, and the QR's (`/join/<code>#<token>`).
import type { Metadata } from 'next';
import { JoinScreen } from '../join-screen';
import '../../demo/demo.css';
import '../join.css';

export const metadata: Metadata = { title: 'Join the table · QuestPal', robots: { index: false } };

export default async function JoinCodePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <main className="demo-page join-page">
      <JoinScreen key={code} code={code.slice(0, 16)} />
    </main>
  );
}
