'use client';

import type { AdminCapPeriod, AdminOverview, FlagKey } from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import type { ApiReply } from '../../lib/demo-api';
import { usd } from '../demo/end/end-card';
import { Invites } from './invites';
import { ReplayExport } from './replay-export';
import { GenerationRuns } from './runs';
import { Traces } from './traces';

const SWITCHES: { key: FlagKey; label: string }[] = [
  { key: 'demo_enabled', label: 'Demo' },
  { key: 'family_enabled', label: 'Family play' },
  { key: 'generation_enabled', label: 'Generation' },
];
const CATEGORY: Record<AdminOverview['spend'][number]['category'], string> = {
  demo: 'Demo',
  family: 'Family',
  testing: 'Testing',
  reserve: 'Reserve',
};
const PERIOD: Record<AdminCapPeriod, string> = {
  lifetime: 'Lifetime',
  monthly: 'This month',
  daily: 'Today',
};

async function api(path: string, body?: unknown): Promise<ApiReply> {
  const res = await fetch(`/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

type Load =
  | { state: 'loading' }
  | { state: 'signed-out' }
  | { state: 'not-admin' }
  | { state: 'error' }
  | { state: 'ready'; overview: AdminOverview; db: boolean };

async function fetchLoad(): Promise<Load> {
  const [o, h] = await Promise.all([
    api('admin/overview').catch(() => null),
    api('health/db').catch(() => null),
  ]);
  if (o?.status === 401) return { state: 'signed-out' };
  if (o?.status === 403) return { state: 'not-admin' };
  if (o?.status !== 200) return { state: 'error' };
  return { state: 'ready', overview: o.body as AdminOverview, db: h?.status === 200 };
}

/** Loads on open, after each switch and on Refresh; no polling, so Neon can sleep (DECISIONS 59). */
export function AdminPanel() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [busy, setBusy] = useState<FlagKey | 'refresh' | null>(null);
  const [message, setMessage] = useState('');

  const refresh = async () => setLoad(await fetchLoad());

  useEffect(() => {
    void fetchLoad().then(setLoad);
  }, []);

  async function toggle(key: FlagKey, value: boolean, label: string) {
    setBusy(key);
    setMessage('Saving…');
    const r = await api('admin/flags', { key, value }).catch(() => null);
    if (r?.status === 200) setMessage(`${label} is now ${value ? 'ON' : 'OFF'}.`);
    else setMessage(`Couldn’t change ${label}. Try again.`);
    await refresh();
    setBusy(null);
  }

  async function reload() {
    setBusy('refresh');
    await refresh();
    setBusy(null);
  }

  if (load.state === 'loading')
    return (
      <p className="account-help" role="status">
        Loading…
      </p>
    );
  if (load.state === 'signed-out' || load.state === 'not-admin')
    return (
      <Panel className="account-done">
        <p>
          {load.state === 'signed-out'
            ? 'Log in to see this page.'
            : 'This page is for the QuestPal admin.'}
        </p>
        <Link className="btn btn-primary" href="/login">
          Go to login
        </Link>
      </Panel>
    );
  return (
    <>
      {load.state === 'error' ? (
        <Panel className="account-done">
          <p role="alert">Couldn’t load the admin numbers.</p>
          <Button onClick={reload} loading={busy === 'refresh'}>
            Try again
          </Button>
        </Panel>
      ) : (
        <AdminBody
          overview={load.overview}
          db={load.db}
          busy={busy}
          message={message}
          onToggle={toggle}
          onRefresh={reload}
        />
      )}
      {/* Each card loads its own list, so a failed overview doesn't hide them (B17). */}
      <Traces />
      <GenerationRuns />
      <Invites />
      <ReplayExport />
    </>
  );
}

export function AdminBody({
  overview,
  db,
  busy = null,
  message = '',
  onToggle,
  onRefresh,
}: {
  overview: AdminOverview;
  db: boolean;
  busy?: FlagKey | 'refresh' | null;
  message?: string;
  onToggle?: (key: FlagKey, value: boolean, label: string) => void;
  onRefresh?: () => void;
}) {
  return (
    <>
      <section className="admin-switches" aria-labelledby="admin-switches">
        <h2 id="admin-switches">Kill switches</h2>
        {SWITCHES.map(({ key, label }) => {
          const on = overview.flags[key];
          return (
            <Button
              key={key}
              size="xl"
              className="admin-switch"
              aria-pressed={on}
              loading={busy === key}
              disabled={busy !== null && busy !== key}
              onClick={() => onToggle?.(key, !on, label)}
            >
              <span className="admin-switch-label">{label}</span>
              {/* The state is aria-pressed for screen readers; a toggle's name stays put. */}
              <span className="admin-switch-state" aria-hidden="true">
                <Icon name={on ? 'check' : 'zzz'} /> {on ? 'ON' : 'OFF'}
              </span>
            </Button>
          );
        })}
        <p className="account-help" role="status">
          {message}
        </p>
      </section>

      <section className="insp admin-card" aria-labelledby="admin-spend">
        <h2 id="admin-spend" className="label">
          Spend
        </h2>
        {overview.spend.map(({ category, caps }) => (
          <div key={category} className="card admin-category">
            <h3>{CATEGORY[category]}</h3>
            {caps.map(({ period, spentUsd, capUsd }) => {
              const pct = capUsd > 0 ? Math.round((spentUsd / capUsd) * 100) : 0;
              return (
                <div key={period} className="admin-cap">
                  <div className="admin-cap-row">
                    <span className="label">{PERIOD[period]}</span>
                    <span>
                      {usd(spentUsd)} / {usd(capUsd)} · {pct}%{pct >= 80 && ' · near cap'}
                    </span>
                  </div>
                  <div className="admin-bar" aria-hidden="true">
                    <span
                      data-high={pct >= 80 || undefined}
                      style={{ width: `${Math.min(pct, 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </section>

      <section className="insp admin-card" aria-labelledby="admin-demo">
        <h2 id="admin-demo" className="label">
          Demo today (UTC)
        </h2>
        <dl className="admin-stats">
          <div>
            <dt className="label">Sessions</dt>
            <dd>{overview.demoToday.sessions}</dd>
          </div>
          <div>
            <dt className="label">Completions</dt>
            <dd>{overview.demoToday.completions}</dd>
          </div>
          <div>
            <dt className="label">Flags</dt>
            <dd>{overview.demoToday.flags}</dd>
          </div>
        </dl>
        <p className="admin-db">
          <span className="label">Database</span>{' '}
          {db ? (
            <span className="admin-ok">
              <Icon name="check" /> OK
            </span>
          ) : (
            <span className="admin-down">Not reachable</span>
          )}
        </p>
      </section>

      <section className="insp admin-card" aria-labelledby="admin-cache">
        <h2 id="admin-cache" className="label">
          Prompt cache
        </h2>
        <dl className="admin-stats">
          {overview.cache.map(({ window, calls, rate }) => (
            <div key={window}>
              <dt className="label">{window === '1h' ? 'Last hour' : 'Last 24 hours'}</dt>
              <dd>{rate === null ? 'No calls yet' : `${Math.round(rate * 100)}%`}</dd>
              <dd>
                {calls} {calls === 1 ? 'call' : 'calls'}
              </dd>
            </div>
          ))}
        </dl>
        <p className="admin-note">Input tokens read from the cache, of all input tokens.</p>
      </section>

      <Button
        onClick={onRefresh}
        loading={busy === 'refresh'}
        disabled={busy !== null && busy !== 'refresh'}
      >
        Refresh
      </Button>
    </>
  );
}
