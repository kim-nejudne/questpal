'use client';

import { EVAL_METRICS, type EvalMetric, type LabData } from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import { modelName, usd } from '../demo/play/under-the-hood';

const CATEGORY: Record<LabData['spend'][number]['category'], string> = {
  demo: 'Demo',
  family: 'Family',
  testing: 'Testing (evals)',
  reserve: 'Reserve',
};

// ---- Formatting (exported for tests).
/** Rates are 0–1 and shown as percentages; theme/age fit is a 1–5 average. */
export const score = (metric: EvalMetric, v: number) =>
  metric === 'theme-age-fit' ? `${v.toFixed(1)}/5` : `${Math.round(v * 1000) / 10}%`;
export function threshold(metric: EvalMetric): string {
  const t = EVAL_METRICS[metric];
  if ('min' in t) return `≥ ${score(metric, t.min)}`;
  if ('max' in t) return `≤ ${score(metric, t.max)}`;
  return 'shown only';
}
const day = (iso: string) => iso.slice(0, 10);
const hash = (h: string) => h.slice(0, 8);

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: LabData };

async function fetchLoad(): Promise<Load> {
  const res = await fetch('/api/lab').catch(() => null);
  if (res?.status !== 200) return { state: 'error' };
  return { state: 'ready', data: (await res.json()) as LabData };
}

export function LabPanel() {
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
        <p role="alert">Couldn’t load the lab numbers.</p>
        <Button onClick={retry} loading={busy}>
          Try again
        </Button>
      </Panel>
    );
  return <LabBody data={load.data} />;
}

export function LabBody({ data }: { data: LabData }) {
  return (
    <>
      <section className="lab-section" aria-labelledby="lab-latest">
        <h2 id="lab-latest">Latest scores</h2>
        {data.suites.length === 0 && <p>No eval runs yet.</p>}
        {data.suites.map(({ suite, model, versions }) => {
          const [latest, before] = versions;
          return (
            <article key={`${suite} ${model}`} className="insp lab-card">
              <h3>
                {suite} · {modelName(model)}
              </h3>
              <p className="lab-meta">
                {day(latest!.lastRunAt)} · prompt {hash(latest!.promptHash)} · run cost{' '}
                {usd(latest!.costUsd)} · commit {latest!.gitSha.slice(0, 7)}
              </p>
              <ul className="lab-scores">
                {Object.entries(latest!.scores).map(([m, s]) => {
                  const metric = m as EvalMetric;
                  const was = before?.scores[metric];
                  return (
                    <li key={metric} className="card">
                      <span className="lab-metric">{EVAL_METRICS[metric].label}</span>
                      <span className="lab-value">
                        <span className={s.ok ? 'lab-ok' : 'lab-fail'}>
                          <Icon name={s.ok ? 'check' : 'raised-hand'} /> {s.ok ? 'pass' : 'fail'}
                        </span>{' '}
                        {score(metric, s.value)} <span className="label">target</span>{' '}
                        {threshold(metric)} · n={s.n}
                        {was && ` · was ${score(metric, was.value)}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </article>
          );
        })}
      </section>

      {data.suites.length > 0 && (
        <section className="lab-section" aria-labelledby="lab-history">
          <h2 id="lab-history">History by prompt version</h2>
          <p>Each prompt version&apos;s newest run, newest version first.</p>
          {data.suites.map(({ suite, model, versions }) => (
            <article key={`${suite} ${model}`} className="insp lab-card">
              <h3>
                {suite} · {modelName(model)}
              </h3>
              <ol className="lab-versions">
                {versions.map((v) => {
                  const all = Object.values(v.scores);
                  return (
                    <li key={v.promptHash} className="card">
                      <span>prompt {hash(v.promptHash)}</span>
                      <span>
                        {day(v.lastRunAt)} · {v.runs} {v.runs === 1 ? 'run' : 'runs'} ·{' '}
                        {all.filter((s) => s.ok).length}/{all.length} pass · {usd(v.costUsd)}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </article>
          ))}
        </section>
      )}

      <section className="lab-section" aria-labelledby="lab-spend">
        <h2 id="lab-spend">Spend per category</h2>
        <p>Totals since launch against each hard cap.</p>
        <ul className="insp lab-card lab-spend">
          {data.spend.map(({ category, spentUsd, capUsd }) => (
            <li key={category} className="card">
              <span className="lab-metric">{CATEGORY[category]}</span>
              <span>
                {usd(spentUsd)} of {usd(capUsd)}
              </span>
              <span className="lab-bar" aria-hidden="true">
                <span style={{ width: `${Math.min((spentUsd / capUsd) * 100, 100)}%` }} />
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="lab-section" aria-labelledby="lab-cache">
        <h2 id="lab-cache">Prompt cache</h2>
        <div className="insp lab-card">
          <p className="lab-big">
            {data.cache.hitRate === null
              ? 'No DM calls yet'
              : `${Math.round(data.cache.hitRate * 100)}% cache hit rate`}
          </p>
          <p className="lab-meta">
            Share of the Dungeon Master&apos;s input tokens read from the cache over the last{' '}
            {data.cache.days} days ({data.cache.calls} calls).
          </p>
        </div>
      </section>
    </>
  );
}
