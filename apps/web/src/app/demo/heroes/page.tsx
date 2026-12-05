// `/demo/heroes` Hero pick (spec §4.1, §4.2; DESIGN.md "/demo/heroes Hero pick"). No mock.
import type { Metadata } from 'next';
import { HeroPick } from './hero-pick';
import '../demo.css';

export const metadata: Metadata = { title: 'Pick your hero · QuestPal' };

export default async function HeroesPage({
  searchParams,
}: {
  searchParams: Promise<{ oneShot?: string | string[] }>;
}) {
  const { oneShot } = await searchParams;
  return (
    <main className="demo-page">
      <a className="demo-back" href="/demo">
        ← All adventures
      </a>
      <HeroPick oneShotId={typeof oneShot === 'string' ? oneShot : ''} />
    </main>
  );
}
