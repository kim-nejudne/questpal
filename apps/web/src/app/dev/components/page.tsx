// Dev-only component sheet (F24): every design-system component and state, in either skin.
// Hidden from the production deploy (VERCEL_ENV, set by Vercel at build); local `next dev` / `next start`,
// CI and previews show it. A production build outside Vercel would show it too.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Showcase } from './showcase';

export const metadata: Metadata = { title: 'Components · QuestPal', robots: { index: false } };

export default function ComponentsPage() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <Showcase />;
}
