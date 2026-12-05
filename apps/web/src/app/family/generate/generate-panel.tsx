'use client';
// `/family/generate` (spec §4.4, F72, DECISIONS 92): the parent picks the choices; the API answers
// once the input gate has passed, and the run goes on in the background. The page follows it as five
// phases by polling, with the run's id in the URL (`?run=`), so a parent can leave and come back.
import type {
  FamilyGenerationRun,
  FamilyGenerationStart,
  GenerationPhase,
  PhaseState,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/button';
import { GenerationFields, inputsFrom } from '../../../components/generation-fields';
import { Icon, type IconName } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { errorOf, familyApi } from '../../../lib/family-api';
import { NotReady } from '../family-panel';

export const PHASE: Record<GenerationPhase, string> = {
  outline: 'Outline',
  world: 'World',
  chapters: 'Chapters',
  rules: 'Rules check',
  safety: 'Safety review',
};
const STATE: Record<PhaseState, { icon: IconName; label: string }> = {
  done: { icon: 'check', label: 'Done' },
  active: { icon: 'writing-hand', label: 'Working…' },
  waiting: { icon: 'hourglass', label: 'Waiting' },
  stopped: { icon: 'raised-hand', label: 'Stopped' },
};
const POLL_MS = 2000;
// Longer than any run takes (minutes of Opus); after it the page asks for a reload.
const POLL_TRIES = 450;

type Access = 'loading' | 'ready' | 'signed-out' | 'no-family' | 'error';
/** What the page ends on, from the start answer or the followed run. */
export type Ending =
  | Exclude<FamilyGenerationStart, { status: 'running' }>
  | { status: 'stored'; campaignId: string | null; scores: FamilyGenerationRun['scores'] };

/** The words for how a run ended. */
export function endingText(e: Ending): string {
  switch (e.status) {
    case 'stored':
      return 'Your campaign is ready! It waits in your family library as a draft until a grown-up looks it over and approves it.';
    case 'duplicate':
      return `You already made a campaign from these choices: ${e.title || 'it’s in your library'}.`;
    case 'rejected':
      return 'That theme or idea can’t be used for a QuestPal story. Try different words.';
    case 'paused':
      return 'Making new campaigns is paused right now. Try again later.';
    case 'failed':
      return e.budget
        ? 'Your family’s QuestPal budget doesn’t have enough left to make a campaign.'
        : 'This campaign couldn’t be finished, so nothing was added to your library. Try again, maybe with different choices.';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The run to follow from the URL; anything but a run id is ignored. */
const runParam = () => {
  const id = new URLSearchParams(window.location.search).get('run');
  return id && UUID.test(id) ? id : null;
};
const setRunParam = (id: string | null) =>
  window.history.replaceState(null, '', id ? `?run=${encodeURIComponent(id)}` : window.location.pathname); // prettier-ignore

export function FamilyGeneratePanel() {
  const [access, setAccess] = useState<Access>('loading');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [run, setRun] = useState<FamilyGenerationRun | null>(null);
  const [ending, setEnding] = useState<Ending | null>(null);
  const following = useRef<string | null>(null);

  useEffect(() => () => void (following.current = null), []); // stops polling once the page is left

  /** Polls the run until it ends (or another run is followed, or the page is left). */
  async function follow(id: string) {
    following.current = id;
    setBusy(true);
    setEnding(null);
    setRunParam(id);
    for (let tries = 0; tries < POLL_TRIES && following.current === id; tries++) {
      const r = await familyApi(`/generation-runs/${id}`).catch(() => null);
      if (following.current !== id) return;
      if (r?.status === 404) {
        setRunParam(null);
        setRun(null);
        setMessage('That campaign run wasn’t found. Make a new one below.');
        setBusy(false);
        return;
      }
      if (r?.status === 200) {
        const now = r.body as FamilyGenerationRun;
        setRun(now);
        if (now.status !== 'running') {
          setMessage('');
          setEnding(
            now.status === 'stored'
              ? { status: 'stored', campaignId: now.campaignId, scores: now.scores }
              : now.status === 'failed'
                ? { status: 'failed', budget: now.budget }
                : { status: now.status },
          );
          setBusy(false);
          return;
        }
        const active = now.phases.filter((p) => p.state === 'active').map((p) => PHASE[p.phase]);
        setMessage(`Working on: ${active.join(' and ')}.`);
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    if (following.current === id) {
      setMessage('Couldn’t check on the campaign. Reload the page to see how it’s going.');
      setBusy(false);
    }
  }

  /** Who is signed in; a family's parent coming back with `?run=` follows that run. */
  const check = () =>
    familyApi('')
      .catch(() => null)
      .then((r) => {
        setAccess(
          r?.status === 200 ? 'ready' : r?.status === 401 ? 'signed-out' : r?.status === 403 ? 'no-family' : 'error', // prettier-ignore
        );
        const id = r?.status === 200 ? runParam() : null;
        if (id) void follow(id);
      });
  useEffect(() => {
    void check();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = inputsFrom(new FormData(e.currentTarget));
    following.current = null;
    setBusy(true);
    setRun(null);
    setEnding(null);
    setRunParam(null);
    setMessage('Checking your choices…');
    const r = await familyApi('/generate', body).catch(() => null);
    if (r?.status === 200) {
      const start = r.body as FamilyGenerationStart;
      if (start.status === 'running') return follow(start.runId);
      setMessage('');
      setEnding(start);
    } else if (r?.status === 409 && errorOf(r) === 'generation_running') {
      const id = (r.body as { runId?: string | null }).runId;
      if (id) {
        setMessage('You’re already making a campaign. Here’s how it’s going.');
        return follow(id);
      }
      setMessage('You’re already making a campaign. Try again in a moment.');
    } else if (r?.status === 401 || r?.status === 403) setAccess(r.status === 401 ? 'signed-out' : 'no-family'); // prettier-ignore
    else setMessage(r?.status === 400 ? 'Check the choices and try again.' : 'Couldn’t start. Try again in a moment.'); // prettier-ignore
    setBusy(false);
  }

  if (access !== 'ready') return <NotReady load={{ state: access }} retry={() => void check()} />;

  return (
    <>
      <form className="account-form" onSubmit={submit}>
        <fieldset className="family-fields" disabled={busy}>
          <p className="account-help">
            Making a campaign uses your family’s QuestPal budget and takes a few minutes. You can
            leave this page: you’ll get an alert when it’s done, and it waits in your library.
          </p>
          <GenerationFields defaultTheme="fantasy" />
          {busy && <p className="account-help">Your choices stay locked while this runs.</p>}
        </fieldset>
        <Button type="submit" variant="primary" size="xl" loading={busy} disabled={busy}>
          <Icon name="sparkles" /> Make my campaign
        </Button>
      </form>
      <p className="account-help" role="status">
        {message}
      </p>
      {run && <Phases phases={run.phases} />}
      {ending && <EndingCard ending={ending} />}
    </>
  );
}

export function Phases({ phases }: { phases: FamilyGenerationRun['phases'] }) {
  return (
    <Panel as="section" className="family-card" aria-labelledby="gen-progress">
      <h2 id="gen-progress">Progress</h2>
      <ol className="generate-phases">
        {phases.map(({ phase, state }) => (
          <li key={phase} className="generate-phase" data-state={state}>
            <span className="family-label">{PHASE[phase]}</span>
            <span>
              <Icon name={STATE[state].icon} /> {STATE[state].label}
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function EndingCard({ ending }: { ending: Ending }) {
  const library = ending.status === 'stored' || ending.status === 'duplicate';
  return (
    <Panel className="account-done">
      <p role={ending.status === 'stored' || ending.status === 'duplicate' ? 'status' : 'alert'}>
        {endingText(ending)}
      </p>
      {ending.status === 'stored' && ending.scores && (
        <p className="account-help">
          Theme fit {ending.scores.themeFit.toFixed(1)} / 5 · Age fit{' '}
          {ending.scores.ageFit.toFixed(1)} / 5
        </p>
      )}
      {ending.status === 'stored' && ending.campaignId ? (
        <Link
          className="btn btn-primary"
          href={`/family/generate?campaign=${encodeURIComponent(ending.campaignId)}`}
        >
          <Icon name="eyes" /> Look it over and approve
        </Link>
      ) : (
        library && (
          <Link className="btn btn-primary" href="/family/library">
            <Icon name="book" /> Open the family library
          </Link>
        )
      )}
    </Panel>
  );
}
