'use client';
// /admin's trace search (spec §7.11, F78): `llm_calls` rows by turn, session, category or error, newest
// first. Ids, numbers and codes only; the API sends tool names, never their arguments.
import { TRACE_LIMIT, type AdminTrace } from '@questpal/shared';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { usd } from '../demo/end/end-card';

const CATEGORIES = ['demo', 'family', 'testing', 'reserve'] as const;
const FIELDS = ['turn', 'session', 'category', 'error'] as const;

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Traces() {
  const [traces, setTraces] = useState<AdminTrace[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const query = new URLSearchParams();
    for (const key of FIELDS) {
      const value = String(form.get(key) ?? '').trim();
      if (value) query.set(key, value);
    }
    setBusy(true);
    setMessage('Searching…');
    const r = await fetch(`/api/admin/traces?${query}`, { cache: 'no-store' }).catch(() => null);
    if (r?.ok) {
      const found = (await r.json()) as AdminTrace[];
      setTraces(found);
      setMessage(
        found.length === TRACE_LIMIT
          ? `The newest ${TRACE_LIMIT} matches.`
          : `${found.length} found.`,
      );
    } else
      setMessage(
        r?.status === 400
          ? 'Check the filters: ids are full UUIDs, and an error is “any” or a code like api_529.'
          : 'Couldn’t search. Try again.',
      );
    setBusy(false);
  }

  return <TracesBody traces={traces} busy={busy} message={message} onSearch={search} />;
}

export function TracesBody({
  traces,
  busy = false,
  message = '',
  onSearch,
}: {
  traces: AdminTrace[] | null;
  busy?: boolean;
  message?: string;
  onSearch?: (e: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <section className="insp admin-card" aria-labelledby="admin-traces">
      <h2 id="admin-traces" className="label">
        Trace search
      </h2>
      <form className="admin-fields" onSubmit={onSearch}>
        <p className="admin-note">
          Every filter is optional. Empty finds the newest calls. A session is a demo guest session
          or a playthrough.
        </p>
        <div className="account-field">
          <label htmlFor="trace-turn">Turn id</label>
          <input
            id="trace-turn"
            name="turn"
            className="field"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="account-field">
          <label htmlFor="trace-session">Session id</label>
          <input
            id="trace-session"
            name="session"
            className="field"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="account-field">
          <label htmlFor="trace-category">Category</label>
          <select id="trace-category" name="category" className="field" defaultValue="">
            <option value="">All</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="account-field">
          <label htmlFor="trace-error">Error (any, or a code)</label>
          <input
            id="trace-error"
            name="error"
            className="field"
            autoComplete="off"
            spellCheck={false}
            placeholder="any"
          />
        </div>
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>
          Search
        </Button>
      </form>
      <p className="admin-note admin-message" role="status">
        {message}
      </p>
      {traces && traces.length > 0 && (
        <ul className="admin-replays">
          {traces.map((t) => (
            <li key={t.id} className="card admin-step" data-status={t.error ? 'failed' : 'ok'}>
              <span>
                {/* The state in words too: the failed row's border color alone isn't enough. */}
                {t.error ? (
                  'Failed'
                ) : (
                  <>
                    <Icon name="check" /> OK
                  </>
                )}{' '}
                · {t.category} · {t.purpose} · {t.model} · {when(t.createdAt)}
              </span>
              <span className="admin-codes">
                in {t.inputTokens} · cache write {t.cacheWriteTokens} · cache read{' '}
                {t.cacheReadTokens} · out {t.outputTokens} · {usd(t.costUsd)}
                {t.ttftMs !== null && ` · first token ${t.ttftMs} ms`}
                {t.totalMs !== null && ` · total ${t.totalMs} ms`}
              </span>
              {t.error && <span className="admin-down">error {t.error}</span>}
              {t.stopReason && <span className="admin-codes">stop {t.stopReason}</span>}
              {t.tools.length > 0 && (
                <span className="admin-codes">tools {t.tools.join(', ')}</span>
              )}
              {t.rejections.length > 0 && (
                <span className="admin-codes">
                  rejected {t.rejections.map((r) => `${r.tool} ${r.code}`).join(', ')}
                </span>
              )}
              {t.verdicts.length > 0 && (
                <span className="admin-codes">
                  verdicts {t.verdicts.map((v) => `${v.stage} ${v.verdict}`).join(', ')}
                </span>
              )}
              {t.retrievedFacts > 0 && (
                <span className="admin-codes">facts retrieved {t.retrievedFacts}</span>
              )}
              <span className="admin-codes">
                call {t.id}
                {t.turnId && ` · turn ${t.turnId}`}
                {t.generationRunId && ` · run ${t.generationRunId}`}
                {t.evalRunId && ` · eval ${t.evalRunId}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
