'use client';
// /admin's generation runs (spec §7.11, F78): the newest library and family runs with their state,
// cost and last error code. Loaded on open, like the rest of the page (no polling, DECISIONS 59).
import type { AdminRunRow } from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Icon } from '../../components/icon';
import { usd } from '../demo/end/end-card';
import { when } from './traces';

export function GenerationRuns() {
  const [runs, setRuns] = useState<AdminRunRow[] | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    fetch('/api/admin/generation-runs', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AdminRunRow[]>) : Promise.reject()))
      .then(setRuns, () => setMessage('Couldn’t load the generation runs.'));
  }, []);
  return <RunsBody runs={runs} message={message} />;
}

export function RunsBody({ runs, message = '' }: { runs: AdminRunRow[] | null; message?: string }) {
  return (
    <section className="insp admin-card" aria-labelledby="admin-runs">
      <h2 id="admin-runs" className="label">
        Generation runs
      </h2>
      {runs === null && !message && <p className="admin-note">Loading…</p>}
      {runs?.length === 0 && <p className="admin-note">No runs yet.</p>}
      {runs && runs.length > 0 && (
        <ul className="admin-replays">
          {runs.map((r) => (
            <li
              key={r.id}
              className="card admin-step"
              data-status={r.status === 'failed' || r.status === 'rejected' ? 'failed' : 'ok'}
            >
              <span>
                {r.category === 'reserve' ? 'Library' : 'Family'} ·{' '}
                {r.status === 'stored' && <Icon name="check" />}
                {r.status === 'stored' && ' '}
                {r.status} · {usd(r.costUsd)} · {when(r.createdAt)}
              </span>
              <span className="admin-codes">
                {r.steps} {r.steps === 1 ? 'step' : 'steps'}
                {r.error && ` · error ${r.error}`}
                {r.finishedAt ? ` · finished ${when(r.finishedAt)}` : ' · not finished'}
              </span>
              <span className="admin-codes">run {r.id}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="admin-note" role="status">
        {message}
      </p>
    </section>
  );
}
