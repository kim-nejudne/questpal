// `/demo` Theme pick (spec §4.1, §4.2; DESIGN.md "/demo Theme pick"). No mock: DESIGN.md's layout.
import type { Metadata } from 'next';
import { ThemePick } from './theme-pick';
import './demo.css';

export const metadata: Metadata = { title: 'Pick an adventure · QuestPal' };

export default function DemoPage() {
  return (
    <main className="demo-page">
      <h1 className="demo-title">Pick an adventure</h1>
      <ThemePick />
    </main>
  );
}
