// The landing's trace card (DESIGN.md "Trace card", spec §4.1): the replay file's 🔧 trace, read-only,
// with the panel's own totals and turn cards. The turn the clip is on is `current`; its tool row that
// made the clip's newest chip is tinted (`link`). Under 1024 px only the current turn shows (landing.css).
import type { DemoTraceView } from '@questpal/shared';
import { Icon } from '../components/icon';
import { Total, TurnCard, usd } from './demo/play/under-the-hood';

export type TraceLink = { turnId: string; tool: string } | null;

/** The turn the disclosure shows: the linked chip's, else the first. */
export const currentTurn = (trace: DemoTraceView, link: TraceLink) =>
  trace.turns.find((t) => t.turnId === link?.turnId) ?? trace.turns[0];

export function TraceCard({
  trace,
  names,
  link,
  id,
}: {
  trace: DemoTraceView;
  names: Record<string, string>;
  link: TraceLink;
  id?: string;
}) {
  const current = currentTurn(trace, link);
  return (
    <div id={id} className="trace-card insp">
      <p className="label trace-label">
        <Icon name="wrench" /> Same turns, under the hood
      </p>
      <dl className="card uth-totals" aria-label="Session totals">
        <Total label="Turns" value={trace.turns.length} />
        <Total label="Cost" value={usd(trace.costUsd)} />
        <Total label="Strikes" value={`${trace.strikes}/${trace.strikesToEnd}`} />
      </dl>
      {trace.turns.map((t, i) => (
        <div key={t.turnId} className="trace-turn" data-current={t === current || undefined}>
          <TurnCard
            turn={t}
            no={i + 1}
            open={i === 0}
            names={names}
            hit={t.turnId === link?.turnId ? link.tool : undefined}
          />
        </div>
      ))}
      <a href="/demo" className="trace-link">
        <span>
          Open the full <Icon name="wrench" label="wrench" /> panel in the demo →
        </span>
      </a>
    </div>
  );
}
