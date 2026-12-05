'use client';

import { THEMES, type ThemeId, type WorkshopCampaign, type WorkshopData } from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import { STATUS, STEP, STEP_ICON } from '../admin/generate/step-labels';
import { modelName, usd } from '../demo/play/under-the-hood';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: WorkshopData };

async function fetchLoad(): Promise<Load> {
  const res = await fetch('/api/workshop').catch(() => null);
  if (res?.status !== 200) return { state: 'error' };
  return { state: 'ready', data: (await res.json()) as WorkshopData };
}

export function WorkshopPanel() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetchLoad().then(setLoad);
  }, []);

  async function retry() {
    setBusy(true);
    setLoad(await fetchLoad());
    setBusy(false);
  }

  if (load.state === 'loading')
    return (
      <p className="account-help" role="status">
        Loading…
      </p>
    );
  if (load.state === 'error')
    return (
      <Panel className="account-done">
        <p role="alert">Couldn’t load the workshop.</p>
        <Button onClick={retry} loading={busy}>
          Try again
        </Button>
      </Panel>
    );
  if (load.data.campaigns.length === 0)
    return <p role="status">No generated library adventures yet.</p>;
  return (
    <>
      {load.data.campaigns.map((c) => (
        <WorkshopCard key={`${c.approvedAt} ${c.title}`} c={c} />
      ))}
    </>
  );
}

const CLASS = { ok: 'lab-ok', skipped: undefined, rejected: 'lab-fail', failed: 'lab-fail' };
const tokens = (n: number) => n.toLocaleString('en-US');

export function WorkshopCard({ c }: { c: WorkshopCampaign }) {
  const theme = THEMES[c.themeId as ThemeId]?.name ?? c.themeId;
  const seconds = c.steps.reduce((t, s) => t + s.latencyMs, 0) / 1000;
  return (
    <section className="lab-section">
      <h2>{c.title}</h2>
      <p>{c.summary}</p>
      <article className="insp lab-card">
        <p className="lab-meta">
          {theme} · ages {c.ageRange.min}–{c.ageRange.max} · {c.length} · {c.tone} · approved{' '}
          {c.approvedAt.slice(0, 10)}
        </p>
        <p className="lab-big">
          {usd(c.costUsd)} · {c.steps.length} steps · {seconds.toFixed(1)} s
        </p>
        <ol className="lab-versions">
          {c.steps.map((s, i) => (
            <li key={i} className="card">
              <span className="lab-metric">
                <span className={CLASS[s.status]}>
                  <Icon name={STEP_ICON[s.status]} /> {STEP[s.step]}: {STATUS[s.status]}
                </span>
                {s.error && ` (${s.error})`}
              </span>
              <span>
                {s.model ? `${modelName(s.model)} · ` : 'code · '}
                {usd(s.costUsd)} · {(s.latencyMs / 1000).toFixed(1)} s
              </span>
              {s.model && (
                <span className="lab-meta">
                  {tokens(s.inputTokens)} in · {tokens(s.cacheReadTokens)} cached ·{' '}
                  {tokens(s.cacheWriteTokens)} cache write · {tokens(s.outputTokens)} out
                </span>
              )}
              {s.verdict && <span>Verdict: {s.verdict}</span>}
              {s.scores && (
                <span>
                  Theme fit {s.scores.themeFit.toFixed(1)}/5 · Age fit {s.scores.ageFit.toFixed(1)}
                  /5
                </span>
              )}
              {s.issues && s.issues.length > 0 && (
                <span className="lab-meta">Found: {s.issues.join(', ')}</span>
              )}
              {s.fixes && s.fixes.length > 0 && (
                <span className="lab-meta">Fixed: {s.fixes.join(', ')}</span>
              )}
            </li>
          ))}
        </ol>
      </article>
    </section>
  );
}
