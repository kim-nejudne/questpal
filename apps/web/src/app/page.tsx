// `/` Landing (DESIGN.md "/ Landing (v2)", spec §4.1). ① the hero is v2 (F82); the sections below are
// v1's until F83–F85 replace them.
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../components/icon';
import { Panel } from '../components/panel';
import { clipOf, parseReplay } from '../lib/replay';
import demo from '../../public/replays/demo.json';
import { Clip } from './clip';
import { Hero } from './hero';
import './landing.css';

// Plain links, not next/link: its prefetch of a route that doesn't exist yet logs a 404 (DECISIONS 48).
const GITHUB = 'https://github.com/kim-nejudne/questpal';
// Checked at build: the server renders the first frame, so a broken file fails `next build`.
const replay = clipOf(parseReplay(demo));

const BUILT: { icon: IconName; title: string; text: string; href: string; link: ReactNode }[] = [
  {
    icon: 'abacus',
    title: 'Rules in code, not in the prompt',
    text: 'Claude changes HP, gold and items only through typed tools that a rules engine checks. Ask for 1000 gold and watch it get rejected.',
    href: '/demo',
    link: (
      <>
        open the <Icon name="wrench" label="wrench" /> panel in the demo →
      </>
    ),
  },
  {
    icon: 'test-tube',
    title: 'Evals on every prompt change',
    text: 'Reading level, safety, spoilers and rules accuracy are scored in CI before a prompt ships.',
    href: '/lab',
    link: '/lab results →',
  },
  {
    icon: 'money-wings',
    title: 'Hard cost caps',
    text: 'Per-visitor limits, a daily budget and a kill switch keep each play to a few cents.',
    href: `${GITHUB}/tree/main/apps/api/src/spend`,
    link: 'code on GitHub →',
  },
];

export default function Home() {
  return (
    <main>
      <Hero />
      <div className="landing">
        <Clip replay={replay} />
        <section id="under-the-hood" className="insp landing-built" aria-labelledby="built">
          <span className="label">How it’s built</span>
          <h2 id="built">The LLM tells the story. Code keeps score.</h2>
          {BUILT.map((c) => (
            <div key={c.title} className="card">
              <h3>
                <Icon name={c.icon} /> {c.title}
              </h3>
              <p>{c.text}</p>
              <a href={c.href}>
                <span>{c.link}</span>
              </a>
            </div>
          ))}
        </section>
        <Panel className="landing-invite">
          <Icon name="family" /> Family accounts are invite-only. The demo is open to everyone.
        </Panel>
        <footer className="landing-footer">
          <a href={GITHUB}>GitHub</a>
          <a href="/lab">/lab</a>
          <a href="/workshop">Campaign Workshop</a>
          <a href="/privacy">Privacy</a>
        </footer>
      </div>
    </main>
  );
}
