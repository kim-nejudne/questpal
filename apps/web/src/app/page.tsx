// `/` Landing (DESIGN.md "/ Landing (v2)", spec §4.1). ① hero (F82), ② clip + trace and ③ steps with the
// art interlude (F83), ④ under the hood (F84), ⑤ live numbers and ⑥ the invite note and footer (F85).
import { Icon } from '../components/icon';
import { Ornament, Panel } from '../components/panel';
import { clipOf, parseReplay } from '../lib/replay';
import demo from '../../public/replays/demo.json';
import { SeeItPlay } from './clip';
import { EngineDiagram } from './engine-diagram';
import { Hero } from './hero';
import { LiveNumbers } from './live-numbers';
import './landing.css';

// Plain links, not next/link: its prefetch of a route that doesn't exist yet logs a 404 (DECISIONS 48).
const GITHUB = 'https://github.com/kim-nejudne/questpal';
// ⑤ reads `GET /api/lab` on the server; the page is regenerated at most every 60 s (spec §13). Set here as
// well as on the fetch, so a build that can't reach the API still revalidates instead of staying static.
export const revalidate = 60;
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
      <EngineDiagram />
      <LiveNumbers />
      <div className="invite-band">
        <div className="invite-plate" aria-hidden="true" />
        <Panel className="invite">
          <p>
            <Icon name="family" /> Family accounts are invite-only. The demo is open to everyone.
          </p>
          <a href="/demo" className="btn btn-primary btn-xl">
            <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M4 2.5v13l11-6.5z" />
            </svg>
            Play the demo
          </a>
        </Panel>
        <footer className="landing-footer">
          <span className="landing-logo">QuestPal</span>
          <nav aria-label="Footer">
            <a href={GITHUB}>GitHub</a>
            <a href="/lab">/lab</a>
            <a href="/workshop">Campaign Workshop</a>
            <a href="/privacy">Privacy</a>
          </nav>
        </footer>
      </div>
    </main>
  );
}
