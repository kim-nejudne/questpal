'use client';
// `/admin/generate` (F49, DECISIONS 71). The run streams over SSE from a POST; if the stream is cut,
// the page follows the run by polling it, since the run itself keeps going on the server.
import {
  CUSTOM_THEME_MAX,
  DEMO_THEME_SLUGS,
  GENERATION_IDEA_MAX,
  THEMES,
  ThemeId,
  type AdminApproval,
  type AdminCampaignView,
  type AdminGenerationRun,
  type GenerationEvent,
  type GenerationInputs,
  type GenerationStep,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/button';
import { Icon } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { sseFrames } from '../../../lib/sse';
import { usd } from '../../demo/end/end-card';
import { download } from '../replay-export';

const STEP: Record<GenerationStep['step'], string> = {
  gate: 'Idea safety check',
  outline: 'Outline',
  expansion: 'Full campaign',
  validate: 'Code checks',
  balance: 'Balance',
  repair: 'Repair',
  review: 'Safety and fit review',
  store: 'Save',
};
const STATUS: Record<GenerationStep['status'], string> = {
  ok: 'Done',
  skipped: 'Skipped',
  rejected: 'Turned away',
  failed: 'Failed',
};
const STEP_ICON = {
  ok: 'check',
  skipped: 'zzz',
  rejected: 'raised-hand',
  failed: 'raised-hand',
} as const;
const LENGTHS = [
  ['one-shot', 'One-shot'],
  ['short', 'Short'],
  ['full', 'Full'],
] as const;
const AGES = ['6-8', '9-10', '11-12'] as const;
const TONES = [
  ['silly', 'Silly'],
  ['adventurous', 'Adventurous'],
  ['mysterious', 'Mysterious'],
] as const;
/** The spoiler sections, in reading order. */
const SECTIONS = [
  ['world', 'World'],
  ['archetypes', 'Heroes'],
  ['chapters', 'Chapters'],
  ['locations', 'Places'],
  ['npcs', 'Characters'],
  ['monsters', 'Monsters'],
  ['encounters', 'Encounters'],
  ['items', 'Items'],
  ['clues', 'Clues'],
  ['ending', 'Ending'],
  ['meta', 'Meta'],
] as const;
const FINISHED: AdminGenerationRun['status'][] = ['rejected', 'paused', 'failed', 'stored'];

type Outcome = Extract<GenerationEvent, { type: 'done' }>['outcome'];
type Access = 'checking' | 'ok' | 'signed-out' | 'not-admin';

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`/api/${path}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()) as T;
}

/** The request body from the form's fields: free text only when filled in. */
export function inputsFrom(form: FormData): GenerationInputs {
  const text = (name: string) => String(form.get(name) ?? '').trim() || undefined;
  const themeId = ThemeId.parse(form.get('themeId'));
  return {
    themeId,
    ...(themeId === 'other' && { customTheme: text('customTheme') }),
    length: form.get('length') as GenerationInputs['length'],
    ageGroup: form.get('ageGroup') as GenerationInputs['ageGroup'],
    tone: form.get('tone') as GenerationInputs['tone'],
    partySize: Number(form.get('partySize')),
    ...(text('idea') && { idea: text('idea') }),
  };
}

export function GeneratePanel() {
  const [access, setAccess] = useState<Access>('checking');
  const [themeId, setThemeId] = useState<ThemeId>('scifi');
  const [idea, setIdea] = useState('');
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<GenerationStep[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [view, setView] = useState<AdminCampaignView | null>(null);
  const [message, setMessage] = useState('');
  const [approving, setApproving] = useState(false);
  const [approveNote, setApproveNote] = useState('');
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true; // stops `follow` polling once the page is left
    },
    [],
  );

  useEffect(() => {
    fetch('/api/admin/me', { cache: 'no-store' })
      .then((r) => setAccess(r.ok ? 'ok' : r.status === 403 ? 'not-admin' : 'signed-out'))
      .catch(() => setAccess('signed-out'));
  }, []);

  async function load(campaignId: string) {
    try {
      setView(await getJson<AdminCampaignView>(`admin/campaigns/${campaignId}`));
    } catch {
      setMessage('Couldn’t load the campaign. Reload the page to try again.');
    }
  }

  async function finish(o: Outcome) {
    setOutcome(o);
    if (o.status === 'stored' || o.status === 'duplicate') await load(o.campaignId);
  }

  /** The stream was cut: the run goes on, so poll it until it ends. */
  async function follow(runId: string) {
    setMessage('Lost the live stream. Following the run…');
    // Up to ~10 minutes: longer than any run's steps take together.
    for (let tries = 0; tries < 120; tries++) {
      await new Promise((r) => setTimeout(r, 5000));
      if (gone.current) return;
      const run = await getJson<AdminGenerationRun>(`admin/generation-runs/${runId}`).catch(
        () => null,
      );
      if (!run) continue;
      setSteps(run.steps);
      if (!FINISHED.includes(run.status)) continue;
      setMessage('');
      const last = run.steps.at(-1);
      if (run.status === 'stored' && run.campaignId) {
        setOutcome(null);
        await load(run.campaignId);
      } else
        setOutcome(
          run.status === 'paused'
            ? { status: 'paused', runId }
            : run.status === 'rejected'
              ? { status: 'rejected', runId, verdict: last?.verdict ?? '' }
              : {
                  status: 'failed',
                  runId,
                  step: last?.step ?? 'gate',
                  error: last?.error ?? '',
                  reasons: last?.issues,
                },
        );
      return;
    }
    setMessage('Couldn’t reach the run. Reload the page later.');
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = inputsFrom(new FormData(e.currentTarget));
    setRunning(true);
    setSteps([]);
    setOutcome(null);
    setView(null);
    setMessage('Starting…');
    let runId: string | null = null;
    let done = false;
    try {
      const res = await fetch('/api/admin/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 401 || res.status === 403) {
        setAccess(res.status === 401 ? 'signed-out' : 'not-admin');
        return;
      }
      if (!res.ok || !res.body) {
        setMessage(
          res.status === 400 ? 'Check the fields and try again.' : 'Couldn’t start. Try again.',
        );
        return;
      }
      setMessage('Working…');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done: ended } = await reader.read();
        if (ended) break;
        const { data, rest } = sseFrames(buffer + value);
        buffer = rest;
        for (const d of data) {
          const event = JSON.parse(d) as GenerationEvent;
          if (event.type === 'run') runId = event.runId;
          else if (event.type === 'step') setSteps((s) => [...s, event.step]);
          else if (event.type === 'error') {
            done = true;
            setMessage('Something went wrong on the server. Check the run at /admin.');
          } else {
            done = true;
            setMessage('');
            await finish(event.outcome);
          }
        }
      }
    } catch {
      // A dropped connection: handled below.
    } finally {
      if (!done && runId) await follow(runId);
      else if (!done) setMessage((m) => (m === 'Working…' ? 'Couldn’t start. Try again.' : m));
      setRunning(false);
    }
  }

  async function approve(campaignId: string) {
    setApproving(true);
    setApproveNote('Approving…');
    const r = await fetch(`/api/admin/campaigns/${campaignId}/approve`, {
      method: 'POST',
      cache: 'no-store',
    }).catch(() => null);
    if (r?.ok) {
      const a = (await r.json()) as AdminApproval;
      setApproveNote(a.slug ? 'Approved. /demo now offers it.' : 'Approved.');
    } else
      setApproveNote(
        r?.status === 409 ? 'It was already approved.' : 'Couldn’t approve it. Try again.',
      );
    await load(campaignId);
    setApproving(false);
  }

  if (access === 'checking')
    return (
      <p className="account-help" role="status">
        Loading…
      </p>
    );
  if (access !== 'ok')
    return (
      <Panel className="account-done">
        <p>
          {access === 'signed-out'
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
      <form className="account-form" onSubmit={submit}>
        <fieldset className="admin-fields" disabled={running}>
          <p className="account-help">
            Paid from the reserve key ($3 lifetime). Every step is shown as it finishes.
          </p>
          <div className="account-field">
            <label htmlFor="gen-theme">Theme</label>
            <select
              id="gen-theme"
              name="themeId"
              className="field"
              value={themeId}
              onChange={(e) => setThemeId(e.target.value as ThemeId)}
            >
              {ThemeId.options.map((id) => (
                <option key={id} value={id}>
                  {THEMES[id].name}
                  {DEMO_THEME_SLUGS[id] ? ' (demo)' : ''}
                </option>
              ))}
            </select>
          </div>
          {themeId === 'other' && (
            <div className="account-field">
              <label htmlFor="gen-custom">Your theme</label>
              <input
                id="gen-custom"
                name="customTheme"
                className="field"
                required
                maxLength={CUSTOM_THEME_MAX}
              />
            </div>
          )}
          <Select id="gen-length" name="length" label="Length" options={LENGTHS} />
          <Select
            id="gen-age"
            name="ageGroup"
            label="Age group"
            options={AGES.map((a) => [a, a.replace('-', '–')] as const)}
            defaultValue="9-10"
          />
          <Select
            id="gen-tone"
            name="tone"
            label="Tone"
            options={TONES}
            defaultValue="adventurous"
          />
          <Select
            id="gen-party"
            name="partySize"
            label="Party size"
            options={['1', '2', '3', '4'].map((n) => [n, n] as const)}
            defaultValue="2"
          />
          <div className="account-field">
            <label htmlFor="gen-idea">Idea (optional)</label>
            <textarea
              id="gen-idea"
              name="idea"
              className="field"
              rows={3}
              maxLength={GENERATION_IDEA_MAX}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              aria-describedby="gen-idea-count"
            />
            <p id="gen-idea-count" className="account-help">
              {idea.length} / {GENERATION_IDEA_MAX}
            </p>
          </div>
        </fieldset>
        <Button type="submit" variant="primary" size="xl" loading={running} disabled={running}>
          Generate
        </Button>
      </form>

      <p className="account-help admin-message" role="status">
        {message}
      </p>
      {steps.length > 0 && <StepList steps={steps} running={running} />}
      {outcome && outcome.status !== 'stored' && outcome.status !== 'duplicate' && (
        <OutcomeNote outcome={outcome} />
      )}
      {view && (
        <CampaignResult
          view={view}
          duplicate={outcome?.status === 'duplicate'}
          approving={approving}
          note={approveNote}
          onApprove={() => approve(view.campaignId)}
          onExport={() =>
            download(`${JSON.stringify(view.campaign, null, 2)}\n`, `${view.campaign.meta.id}.json`)
          }
        />
      )}
    </>
  );
}

function Select({
  id,
  name,
  label,
  options,
  defaultValue,
}: {
  id: string;
  name: string;
  label: string;
  options: readonly (readonly [string, string])[];
  defaultValue?: string;
}) {
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} className="field" defaultValue={defaultValue}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Each finished step: name, state in words, cost and time; codes for what it found or fixed. */
export function StepList({ steps, running }: { steps: GenerationStep[]; running: boolean }) {
  const total = steps.reduce((t, s) => t + s.costUsd, 0);
  return (
    <section className="insp admin-card" aria-labelledby="gen-steps">
      <h2 id="gen-steps" className="label">
        Steps
      </h2>
      <ol className="admin-steps">
        {steps.map((s, i) => (
          <li key={i} className="card admin-step" data-status={s.status}>
            <div className="admin-cap-row">
              <span>
                <Icon name={STEP_ICON[s.status]} /> {STEP[s.step]}: {STATUS[s.status]}
                {s.error && ` (${s.error})`}
              </span>
              <span>
                {usd(s.costUsd)} · {(s.latencyMs / 1000).toFixed(1)} s
              </span>
            </div>
            {s.scores && (
              <span>
                Theme fit {s.scores.themeFit.toFixed(1)} / 5 · Age fit {s.scores.ageFit.toFixed(1)}{' '}
                / 5
              </span>
            )}
            {s.issues && s.issues.length > 0 && (
              <span className="admin-codes">Found: {s.issues.join(', ')}</span>
            )}
            {s.fixes && s.fixes.length > 0 && (
              <span className="admin-codes">Fixed: {s.fixes.join(', ')}</span>
            )}
          </li>
        ))}
      </ol>
      <p>
        {running ? 'Working on the next step… ' : ''}Total {usd(total)}
      </p>
    </section>
  );
}

export function OutcomeNote({
  outcome,
}: {
  outcome: Exclude<Outcome, { status: 'stored' | 'duplicate' }>;
}) {
  return (
    <Panel className="account-done">
      <p role="alert">
        {outcome.status === 'paused'
          ? 'Generation is switched off. Turn it on at /admin and try again.'
          : outcome.status === 'rejected'
            ? `The idea was turned away by the safety check (${outcome.verdict}). Nothing was generated.`
            : `The run failed at “${STEP[outcome.step]}” (${outcome.error}).`}
      </p>
      {outcome.status === 'failed' && outcome.reasons && outcome.reasons.length > 0 && (
        <p className="admin-codes">Still wrong: {outcome.reasons.join(', ')}</p>
      )}
    </Panel>
  );
}

/** The campaign with every spoiler (admin only), its scores, Approve and Export JSON. */
export function CampaignResult({
  view,
  duplicate = false,
  approving = false,
  note = '',
  onApprove,
  onExport,
}: {
  view: AdminCampaignView;
  duplicate?: boolean;
  approving?: boolean;
  /** What the last Approve tap did, beside the buttons. */
  note?: string;
  onApprove?: () => void;
  onExport?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { campaign: c } = view;
  const demo = DEMO_THEME_SLUGS[c.meta.themeId as ThemeId];
  return (
    <section className="admin-result" aria-labelledby="gen-result">
      <Panel className="account-done">
        <h2 id="gen-result">{c.meta.title}</h2>
        {duplicate && (
          <p>These choices already made this campaign, so nothing new was generated.</p>
        )}
        <p className="account-help">
          {THEMES[c.meta.themeId as ThemeId]?.name ?? c.meta.themeId} · ages {c.meta.ageRange.min}–
          {c.meta.ageRange.max} · {c.meta.tone} · {c.meta.length}
        </p>
        <p>{c.meta.summary.public}</p>
        <p>
          <strong>Big secret:</strong> {c.world.dmOnly.bigSecret}
        </p>
        <p>
          <strong>Status:</strong>{' '}
          {view.status === 'approved'
            ? view.slug
              ? `Approved · on /demo as ${view.slug}`
              : 'Approved'
            : view.status === 'draft'
              ? 'Draft, waiting for approval'
              : 'Archived'}
        </p>
        {(view.scores || view.costUsd !== null) && (
          <p className="admin-codes">
            {view.scores &&
              `Theme fit ${view.scores.themeFit.toFixed(1)} / 5 · Age fit ${view.scores.ageFit.toFixed(1)} / 5`}
            {view.scores && view.costUsd !== null && ' · '}
            {view.costUsd !== null && `Cost ${usd(view.costUsd)}`}
          </p>
        )}
        {view.status === 'draft' && !confirming && (
          <Button
            variant="primary"
            icon="check"
            loading={approving}
            disabled={approving}
            onClick={() => setConfirming(true)}
          >
            Approve
          </Button>
        )}
        {view.status === 'draft' && confirming && (
          <div className="admin-confirm">
            <p>
              {demo
                ? 'Approve it? Visitors can then play it from /demo, in place of any earlier one of this theme.'
                : 'Approve it? It joins the library.'}
            </p>
            <Button
              variant="primary"
              icon="check"
              onClick={() => {
                setConfirming(false);
                onApprove?.();
              }}
            >
              Yes, approve
            </Button>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        )}
        <Button icon="scroll" onClick={onExport}>
          Export JSON
        </Button>
        <p className="admin-message" role="status">
          {note}
        </p>
      </Panel>
      <section className="insp admin-card" aria-labelledby="gen-spoilers">
        <h2 id="gen-spoilers" className="label">
          Everything (spoilers)
        </h2>
        {SECTIONS.map(([key, label]) => {
          const value = c[key];
          return (
            <details key={key} className="card admin-section">
              <summary>
                {label}
                {Array.isArray(value) ? ` (${value.length})` : ''}
              </summary>
              <pre>{JSON.stringify(value, null, 2)}</pre>
            </details>
          );
        })}
      </section>
    </section>
  );
}
