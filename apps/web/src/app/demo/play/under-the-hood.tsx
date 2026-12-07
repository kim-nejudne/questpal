'use client';
// The 🔧 Under-the-hood panel (spec §9.2, DESIGN.md "🔧 Under-the-hood panel", mock `demo-play`
// panel): a bottom sheet on phones (40% peek, 90% full), a 420 px side panel from 1024 px. Sticky
// session totals, then one card per stored turn, newest first and open. Everything comes from
// `GET /api/demo/trace`, which only holds what players may see. Inspector register in every skin.
import type { DemoTraceTurn, DemoTraceView, TraceToolCall } from '@questpal/shared';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/button';
import { Icon } from '../../../components/icon';
import { demoApi } from '../../../lib/demo-api';
import type { ChipTarget } from './story';
import './trace-cards.css';

export type PanelSize = 'peek' | 'full';
/** Where the panel scrolls once its data is in: a chip's call, or the Try turn's rejection. */
export type PanelTarget = ChipTarget | { tryTurnId: string };

// ---- Formatting (exported for tests).
export const kilo = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);
export const ms = (n: number | null) =>
  n === null ? '–' : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`;
export const usd = (n: number) => (n > 0 && n < 0.001 ? '<$0.001' : `$${n.toFixed(3)}`);
/** `claude-sonnet-5-5` → `sonnet-5.5`. */
export const modelName = (m: string) =>
  m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, '-$1.$2');
const inTokens = (t: DemoTraceTurn) => t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens;
const rejections = (t: DemoTraceTurn) => t.tools.filter((c) => !c.ok).length;
const facts = (n: number) => `${n} ${n === 1 ? 'fact' : 'facts'}`;
/**
 * §7.8's RAG mode, as §3 words it ("all memory, 3.1k tokens" or "top 8 of 41 facts"), then the
 * retrieved fact ids, shortened.
 */
export const memoryText = (m: DemoTraceTurn['memory']) =>
  !m
    ? 'not recorded'
    : (m.mode === 'all'
        ? `all memory, ${kilo(m.tokens)} tokens · ${facts(m.facts)}`
        : `top ${m.facts} of ${facts(m.total)}`) +
      (m.factIds.length ? ` · ${m.factIds.map((id) => id.slice(0, 8)).join(' ')}` : '');

/** The collapsed args: values only, heroes first, ids as names (`{ Wren, 1000 }`). */
export function argSummary(args: Record<string, unknown>, names: Record<string, string>): string {
  // Stored args come back in jsonb's key order; heroes lead, as in the mock.
  const hero = (k: string) => (/hero/i.test(k) ? 0 : 1);
  const vals = Object.entries(args)
    .sort(([a], [b]) => hero(a) - hero(b) || a.localeCompare(b))
    .flatMap(([, v]) => [v].flat())
    .map((v) => (typeof v === 'string' ? (names[v] ?? v) : JSON.stringify(v)));
  return vals.length ? `{ ${vals.join(', ')} }` : '{ }';
}

type Props = {
  size: PanelSize;
  onSize: (size: PanelSize) => void;
  onClose: () => void;
  /** Changes when a turn is stored (or blocked), so the panel reads the trace again. */
  version?: number;
  /** A recorded session's trace (`/demo/paused`): shown as is, nothing is fetched. */
  recorded?: DemoTraceView;
  /** Hero ids → names, for the args. */
  names: Record<string, string>;
  target: PanelTarget | null;
};

export function UnderTheHood({ size, onSize, onClose, version, names, target, recorded }: Props) {
  const [fetched, setTrace] = useState<DemoTraceView | null>(null);
  const trace = recorded ?? fetched;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    if (recorded) return;
    let live = true;
    demoApi('trace')
      .then((r) => {
        if (!live) return;
        setFailed(r.status !== 200);
        if (r.status === 200) setTrace(r.body as DemoTraceView);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [version, attempt, recorded]);

  // Opening moves focus in (a non-modal dialog: the story and its chips stay usable).
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('.uth-close')?.focus();
  }, []);
  // Escape closes it from anywhere, as focus may be back in the story after a chip tap.
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  // Jump to the target's tool call once the trace holds it.
  useEffect(() => {
    if (!trace || !target || !root.current) return;
    let row: HTMLElement | null | undefined;
    if ('tryTurnId' in target) {
      const card = root.current.querySelector<HTMLElement>(`.uth-turn[data-turn="${target.tryTurnId}"]`); // prettier-ignore
      row = card?.querySelector<HTMLElement>('.uth-tool[data-ok="false"]');
    } else {
      const rows = [
        ...root.current.querySelectorAll<HTMLElement>(
          `.uth-turn[data-turn="${target.turnId}"] .uth-tool[data-tool="${target.tool}"][data-ok="${!target.rejected}"]`,
        ),
      ];
      // shortcut: a call whose events made several chips maps them to later calls of the same
      // tool; clamped to the last one. Exact if the stream ever tags events with their call.
      row = rows[Math.min(target.nth, rows.length - 1)];
    }
    if (!row) return;
    row.closest('details')!.open = true;
    root.current.querySelectorAll('.uth-hit').forEach((el) => el.classList.remove('uth-hit'));
    row.classList.add('uth-hit');
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
  }, [trace, target]);

  const turns = trace ? [...trace.turns].reverse() : [];
  const newest = turns[0];
  const timed = trace?.turns.filter((t) => t.totalMs > 0) ?? [];
  const sum = (f: (t: DemoTraceTurn) => number, ts = trace?.turns ?? []) =>
    ts.reduce((n, t) => n + f(t), 0);
  return (
    <>
      <div className="uth-scrim" aria-hidden="true" />
      <section
        ref={root}
        className="uth insp"
        data-size={size}
        role="dialog"
        aria-modal="false"
        aria-labelledby="uth-title"
      >
        <button
          type="button"
          className="uth-handle"
          aria-label={size === 'peek' ? 'Show more of the panel' : 'Show less of the panel'}
          aria-expanded={size === 'full'}
          onClick={() => onSize(size === 'peek' ? 'full' : 'peek')}
        />
        <div className="uth-head">
          <h2 id="uth-title">
            <Icon name="wrench" /> Under the hood
          </h2>
          <button
            type="button"
            className="btn btn-icon uth-close"
            aria-label="Close"
            onClick={onClose}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        <div className="uth-scroll">
          {failed && (
            <p className="uth-muted" role="status">
              {trace ? 'These numbers may be out of date.' : 'The numbers are taking a nap.'}{' '}
              <Button size="sm" className="uth-copy" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </p>
          )}
          {!failed && !trace && <p className="uth-muted">Reading the logbook…</p>}
          {trace && (
            <dl className="card uth-totals" aria-label="Session totals">
              <Total label="Turns" value={trace.turns.length} />
              <Total label="Cost" value={usd(trace.costUsd)} />
              <Total
                label="Avg time"
                value={
                  timed.length ? ms(Math.round(sum((t) => t.totalMs, timed) / timed.length)) : '–'
                }
              />
              <Total label="Tokens in" value={kilo(sum(inTokens))} />
              <Total label="Cached" value={kilo(sum((t) => t.cacheReadTokens))} tone="ok" />
              <Total label="Out" value={kilo(sum((t) => t.outputTokens))} />
              <Total label="Rejected" value={sum(rejections)} tone="rej" />
              <Total label="Strikes" value={`${trace.strikes}/${trace.strikesToEnd}`} />
              <Total
                label="Prompt"
                value={newest?.prompt ? `${newest.prompt.name} v${newest.prompt.version}` : '–'}
              />
            </dl>
          )}
          {turns.map((t, i) => (
            <TurnCard key={t.turnId} turn={t} no={turns.length - i} open={i === 0} names={names} />
          ))}
        </div>
      </section>
    </>
  );
}

export function Total({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: 'ok' | 'rej';
}) {
  return (
    <div>
      <dt className="label">{label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}

export function TurnCard({
  turn: t,
  no,
  open,
  names,
  hit,
}: {
  turn: DemoTraceTurn;
  no: number;
  open: boolean;
  names: Record<string, string>;
  /** The landing: this tool's first accepted call is the one the clip's chip came from (tinted). */
  hit?: string;
}) {
  const hitAt = hit ? t.tools.findIndex((c) => c.ok && c.name === hit) : -1;
  const all = inTokens(t);
  const cached = all ? Math.round((t.cacheReadTokens / all) * 100) : 0;
  const rej = rejections(t);
  const tools = t.tools.filter((c) => c.name !== 'end_turn').length;
  return (
    <details className="card uth-turn" data-turn={t.turnId} open={open}>
      <summary>
        <b>
          T{no} · {t.model ? modelName(t.model) : 'no model'}
        </b>
        <span className="uth-muted">
          {ms(t.totalMs)} · {usd(t.costUsd)} · {tools} {tools === 1 ? 'tool' : 'tools'}
          {rej > 0 && (
            <>
              {' '}
              · {rej} <Icon name="raised-hand" />
            </>
          )}
        </span>
      </summary>
      <dl className="uth-kv">
        <dt className="label">Tokens</dt>
        <dd>
          <span className="uth-bar" aria-hidden="true">
            <i style={{ width: `${100 - cached}%` }} />
            <i style={{ width: `${cached}%` }} />
          </span>
          {kilo(all)} in · <span className="ok">{kilo(t.cacheReadTokens)} cached</span> ·{' '}
          {kilo(t.outputTokens)} out
        </dd>
        <dt className="label">Time</dt>
        <dd>
          first token {ms(t.firstTokenMs)} · total {ms(t.totalMs)}
        </dd>
        <dt className="label">Tools</dt>
        <dd>
          {t.tools.length
            ? t.tools.map((c, i) => <ToolRow key={i} call={c} names={names} linked={i === hitAt} />)
            : 'none'}
        </dd>
        <dt className="label">Guard</dt>
        <dd>
          input{' '}
          {t.guard.input === null ? (
            <span className="uth-muted">skipped (not typed)</span>
          ) : (
            <span className={t.guard.input === 'ok' ? 'ok' : 'rej'}>
              {t.guard.input === 'ok' ? '✓' : <Icon name="raised-hand" />} {t.guard.input}
            </span>
          )}
          {' · '}output{' '}
          {t.guard.output ? (
            <>
              <span className={t.guard.output.verdict === 'pass' ? 'ok' : 'rej'}>
                {t.guard.output.verdict === 'pass' ? (
                  '✓ pass'
                ) : (
                  <>
                    <Icon name="raised-hand" /> {t.guard.output.verdict}
                  </>
                )}
                {t.guard.output.category && ` (${t.guard.output.category})`}
              </span>{' '}
              <span className="uth-muted">
                ({modelName(t.guard.output.model)}, {ms(t.guard.output.ms)})
              </span>
            </>
          ) : (
            <span className="uth-muted">not checked</span>
          )}
        </dd>
        <dt className="label">Memory</dt>
        <dd className="uth-muted">{memoryText(t.memory)}</dd>
        <dt className="label">Prompt</dt>
        <dd>
          {t.prompt ? (
            <>
              {t.prompt.name} v{t.prompt.version} · {t.prompt.hash.slice(0, 7)}{' '}
              <Copy text={t.prompt.hash} label="Copy the prompt hash" />
            </>
          ) : (
            <span className="uth-muted">none (a scripted line)</span>
          )}
        </dd>
      </dl>
    </details>
  );
}

function ToolRow({
  call: c,
  names,
  linked,
}: {
  call: TraceToolCall;
  names: Record<string, string>;
  linked?: boolean;
}) {
  const json = JSON.stringify(c.ok ? { args: c.args, events: c.events ?? [] } : { args: c.args }, null, 2); // prettier-ignore
  return (
    <div
      className="uth-tool"
      data-tool={c.name}
      data-ok={c.ok}
      data-linked={linked || undefined}
      tabIndex={-1}
    >
      <details>
        <summary>
          <span className={c.ok ? 'ok' : 'rej'}>
            {c.ok ? '✓' : <Icon name="raised-hand" />} {c.name}
          </span>{' '}
          <span className="uth-muted">{argSummary(c.args, names)}</span>
        </summary>
        <pre>{json}</pre>
        <Copy text={json} label={`Copy ${c.name}'s arguments`} />
      </details>
      {c.ok ? (
        <div className="uth-muted">
          → {c.events?.length ? c.events.map((e) => e.type).join(', ') : 'ok'}
        </div>
      ) : (
        <div className="rej">
          → rejected: {c.code}
          {c.reason && <div className="uth-reason">“{c.reason}”</div>}
        </div>
      )}
    </div>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <Button
      size="sm"
      className="uth-copy"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => setDone(true),
          () => {},
        );
      }}
    >
      {done ? 'copied' : '{ } copy'}
      <span className="sr-only" role="status">
        {done ? 'Copied' : ''}
      </span>
    </Button>
  );
}
