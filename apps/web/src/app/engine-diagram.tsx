// ④ Under the hood (DESIGN.md "Architecture diagram", "/ Landing (v2)" ④). HTML text on a 6-column
// grid with aria-hidden SVG arrows: a screen reader reads the six steps as a list, then the reject
// loop's pill and the output check. The callouts render twice (a row on desktop, under their node
// below 1024 px); CSS shows one set, so assistive tech meets one.
import { CAPS, type SpendCap } from '@questpal/shared';
import type { ReactNode } from 'react';
import { Icon } from '../components/icon';

const GITHUB = 'https://github.com/kim-nejudne/questpal';

/** Fixed line breaks: no line is longer than 14 characters, so no token wraps at 1024 px. */
export const NODES = [
  { title: 'Player action', lines: ['seat or demo', 'voice or text', 'input guard'] },
  { title: 'Claude (LLM)', lines: ['LlmService', 'the SDK caller', 'spend-capped'] },
  { title: 'Typed DM tools', lines: ['request_check', 'apply_damage', 'heal, …', 'Zod-validated'] },
  { title: 'Rules engine', lines: ['packages/rules', 'pure: no I/O,', 'no clock', 'seeded RNG'] },
  {
    title: 'Player projection',
    lines: ['strips dmOnly:', 'monster HP,', 'hidden places,', 'costs'],
  },
  { title: 'TV + phones', lines: ['SSE', 'renders engine', 'state only'] },
] as const;

const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
/** "demo: $0.30/session · $1.50/day · $45 lifetime", from the caps the API enforces. */
export function capsLine(cap: SpendCap = CAPS.demo): string {
  const parts = [
    cap.perSession !== undefined && `${money(cap.perSession)}/session`,
    cap.daily !== undefined && `${money(cap.daily)}/day`,
    `${money(cap.lifetime)} lifetime`,
  ].filter(Boolean);
  return `demo: ${parts.join(' · ')}`;
}

type Tone = 'state' | 'narration' | 'reject';
interface Note {
  tone: Tone;
  label?: ReactNode;
  title: string;
  text: string;
  mono: string;
  href?: string;
  link?: ReactNode;
}

const CAPS_NOTE: Note = {
  tone: 'state',
  label: 'At 02 · Claude',
  title: 'Hard cost caps',
  text: 'Every call reserves its worst case under a lock, then settles from real usage. A capped category refuses before it calls. Kill switch included.',
  mono: capsLine(),
  href: `${GITHUB}/tree/main/apps/api/src/spend`,
  link: 'Caps in code on GitHub →',
};
const RULES_NOTE: Note = {
  tone: 'reject',
  label: 'At 04 · Rules engine',
  title: 'Rules in code, not in the prompt',
  text: 'Ask the DM for 1000 gold: the engine rejects the tool call, Claude gets the reason, and the story moves on without the gold.',
  mono: 'same state + command + seed → same result',
  href: '/demo',
  link: (
    <>
      Try it in the demo’s <Icon name="wrench" label="wrench" /> panel →
    </>
  ),
};
const EVALS_NOTE: Note = {
  tone: 'narration',
  label: 'Before any prompt ships',
  title: 'Evals on every prompt change',
  text: 'Reading level, kid safety, spoilers, injection and tool accuracy are scored in CI; the latest run is below.',
  mono: 'hard gates 100% · soft gates ≥90–95%',
  href: '/lab',
  link: '/lab results →',
};
/** Below 1024 px the lanes aren't drawn, so two callouts say what they show. */
const NARRATION_NOTE: Note = {
  tone: 'narration',
  label: '┄ Narration lane',
  title: 'Narration takes the other lane',
  text: 'Claude’s text skips the engine: it waits for the output check, then shows on the TV and is read aloud.',
  mono: 'never sets state',
};
const BOUNCE_NOTE: Note = {
  ...RULES_NOTE,
  label: (
    <>
      <Icon name="repeat" /> Back to 02
    </>
  ),
};
/** The callouts under each node below 1024 px; caps and evals drop their "At 02" labels there. */
const UNDER: Record<number, Note[]> = {
  1: [{ ...CAPS_NOTE, label: undefined }, NARRATION_NOTE],
  3: [BOUNCE_NOTE],
  5: [{ ...EVALS_NOTE, label: undefined }],
};

const HEAD = { right: 'M-8 -5L0 0L-8 5Z', down: 'M-5 -8L0 0L5 -8Z', up: 'M-5 8L0 0L5 8Z' };
/** A line across its box, with a filled head at the end it points to. */
function Arrow({ dir, className }: { dir: keyof typeof HEAD; className: string }) {
  const across = dir === 'right';
  return (
    <svg className={`arrow ${className}`} aria-hidden="true" focusable="false">
      <line
        x1={across ? 0 : '50%'}
        y1={across ? '50%' : 0}
        x2={across ? '100%' : '50%'}
        y2={across ? '50%' : '100%'}
      />
      <svg
        x={across ? '100%' : '50%'}
        y={dir === 'down' ? '100%' : dir === 'up' ? 0 : '50%'}
        overflow="visible"
      >
        <path d={HEAD[dir]} />
      </svg>
    </svg>
  );
}

function Callout({ note }: { note: Note }) {
  return (
    <div className="callout" data-tone={note.tone}>
      {note.label && <p className="label">{note.label}</p>}
      <h3>{note.title}</h3>
      <p>{note.text}</p>
      <p className="callout-mono">{note.mono}</p>
      {note.href && (
        <a href={note.href}>
          <span>{note.link}</span>
        </a>
      )}
    </div>
  );
}

export function EngineDiagram() {
  return (
    <section id="under-the-hood" className="lsec uth-block insp" aria-labelledby="uth-title">
      <p className="label">Under the hood · one turn</p>
      <h2 id="uth-title">The LLM narrates. Code enforces.</h2>
      <p className="uth-lede">
        Model text never sets state. Every change to HP, gold, items or location is a typed tool
        call that packages/rules checks, and every screen renders only engine state.
      </p>
      <div className="flow">
        <ol className="flow-nodes" role="list">
          {NODES.map((n, i) => (
            <li key={n.title}>
              <div className="flow-node">
                <span className="flow-step">0{i + 1}</span>
                <strong className="flow-title">{n.title}</strong>
                <span className="flow-detail">
                  {n.lines.map((line, j) => (
                    <span key={line}>
                      {/* Below 1024 px the lines run on; a separator unless the line ends mid-phrase. */}
                      {j > 0 && (
                        <span className="flow-sep">
                          {/[,:]$/.test(n.lines[j - 1]!) ? ' ' : ' · '}
                        </span>
                      )}
                      {line}
                    </span>
                  ))}
                </span>
                {i < NODES.length - 1 && <Arrow dir="right" className="flow-next" />}
              </div>
              {UNDER[i]?.map((note) => (
                <Callout key={note.title + 'under'} note={note} />
              ))}
              {i < NODES.length - 1 && <Arrow dir="down" className="flow-down" />}
            </li>
          ))}
        </ol>
        <div className="flow-loop" aria-hidden="true">
          <span>
            <Arrow dir="down" className="loop-head" />
          </span>
        </div>
        <p className="flow-pill">
          <Icon name="raised-hand" /> rejected: reason goes back to Claude, state unchanged
        </p>
        <div className="flow-lane">
          <span className="lane-seg lane-in" aria-hidden="true">
            <span className="lane-label">narration text</span>
            <Arrow dir="right" className="lane-head" />
          </span>
          <p className="flow-check">
            <b>Output check</b>
            <span>pass → shown + spoken</span>
          </p>
          <span className="lane-seg lane-up" aria-hidden="true">
            <Arrow dir="up" className="lane-head" />
          </span>
        </div>
      </div>
      <ul className="flow-legend">
        <li data-tone="state">state: typed tool calls the engine checks</li>
        <li data-tone="narration">narration: shown only after the output check</li>
        <li data-tone="reject">rejected: nothing changes</li>
      </ul>
      <div className="callouts">
        {[CAPS_NOTE, RULES_NOTE, EVALS_NOTE].map((note) => (
          <Callout key={note.title} note={note} />
        ))}
      </div>
    </section>
  );
}
