// `/` Landing (DESIGN.md "/ Landing (v2)", spec §4.1). ① hero (F82), ② clip + trace and ③ steps with the
// art interlude (F83) are v2; the sections below them are v1's until F84–F85 replace them.
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../components/icon';
import { Ornament, Panel } from '../components/panel';
import { clipOf, parseReplay } from '../lib/replay';
import demo from '../../public/replays/demo.json';
import { SeeItPlay } from './clip';
import { Hero } from './hero';
import './landing.css';

// Plain links, not next/link: its prefetch of a route that doesn't exist yet logs a 404 (DECISIONS 48).
const GITHUB = 'https://github.com/kim-nejudne/questpal';
// Checked at build: the server renders the first frame, so a broken file fails `next build`.
const file = parseReplay(demo);
const replay = clipOf(file);
const trace = file.trace ?? fail('replay: the landing needs the file’s trace');
function fail(why: string): never {
  throw new Error(why);
}

const STEPS = [
  {
    art: 'tv',
    title: 'The TV tells the story',
    text: 'Claude narrates on the shared screen and reads it aloud, with the map and the party’s hit points beside it.',
  },
  {
    art: 'phones',
    title: 'Kids act on their phones',
    text: 'Each kid joins with a 4-letter code, says or taps what their hero does, then taps Ready. No app to install.',
  },
  {
    art: 'engine',
    title: 'The engine keeps score',
    text: 'Claude asks for a roll; the engine checks the request, rolls with a seeded RNG and updates HP, gold and items, or rejects the move.',
  },
] as const;
// The spots' sizes, so they reserve their space before they load.
const SPOT = { tv: [560, 585], phones: [560, 523], engine: [560, 717] } as const;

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
    <main className="landing-page">
      <Hero />
      <SeeItPlay
        replay={replay}
        title={file.title ?? 'Demo replay'}
        trace={trace}
        names={file.names ?? {}}
      />
      <section className="lsec steps" aria-labelledby="steps-title">
        <p className="eyebrow">How a session works</p>
        <h2 id="steps-title">One TV, a phone per kid, one referee.</h2>
        <p className="lede">
          The family plays together in the room. Claude runs the table; the code keeps everyone
          honest.
        </p>
        <ol className="steps-list">
          {STEPS.map((s, i) => (
            <li key={s.art}>
              {/* Decorative: the step's title says it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="step-art"
                src={`/landing/steps/${s.art}.webp`}
                alt=""
                width={SPOT[s.art][0]}
                height={SPOT[s.art][1]}
                loading="lazy"
              />
              <span className="step-no" aria-hidden="true">
                {i + 1}
              </span>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </li>
          ))}
        </ol>
      </section>
      {/* The active skin's plate (landing.css picks it from <html data-skin>). */}
      <div className="interlude">
        <div className="interlude-plate" aria-hidden="true" />
        <Ornament />
        <p className="interlude-line">Behind every roll, one pure function.</p>
        <p className="interlude-sub">Same state, same command, same seed: same result.</p>
      </div>
      <div className="landing">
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
