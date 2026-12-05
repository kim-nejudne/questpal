// `/` Landing (DESIGN.md "/ Landing", mock docs/design/mocks-src/landing.html, spec §4.1).
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../components/icon';
import { Ornament, Panel } from '../components/panel';
import { clipOf, parseReplay } from '../lib/replay';
import demo from '../../public/replays/demo.json';
import { Clip } from './clip';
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
    <main className="landing">
      <nav className="landing-nav">
        <span className="landing-logo">QuestPal</span>
        <a href="/login">Family login</a>
      </nav>
      <section className="landing-hero">
        <Ornament />
        <h1>Claude is the Dungeon Master.</h1>
        <p>
          Kid-friendly tabletop adventures. The family gathers around the TV, and every kid plays on
          a phone.
        </p>
        {/* /demo sends a visitor on to /demo/paused when the demo is off (F26, DECISIONS 48). */}
        <a href="/demo" className="btn btn-primary btn-xl landing-play">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M4 2.5v13l11-6.5z" />
          </svg>
          Play the demo
        </a>
        <p className="landing-meta">~8 min · no sign-up · made for your phone</p>
      </section>
      <Clip replay={replay} />
      <section className="insp landing-built" aria-labelledby="built">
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
    </main>
  );
}
