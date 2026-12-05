'use client';
// The approval screen (`/family/generate?campaign=<id>`, spec §4.4, F73, DECISIONS 93): the newest
// version as a player-safe summary with its fit scores; "Show spoilers (grown-ups only)" behind the
// parent PIN, each section with "Rewrite this part"; and Approve, which puts it in the library.
// Model text renders as text nodes only (pretty JSON inside <pre>, as the admin's spoilers).
import {
  isCampaignPart,
  type CampaignSpoilers,
  type FamilyCampaignView,
  type FamilyGenerationRun,
  type FamilyGenerationStart,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/button';
import { Icon } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { errorOf, familyApi } from '../../../lib/family-api';
import { NotReady, PinInput, pinMessage } from '../family-panel';
import { LENGTH_LABEL, themeName } from '../library/library-panel';

const POLL_MS = 2000;
const POLL_TRIES = 300; // a part takes a minute or two; after ten minutes the page asks for a reload

type Load =
  | { state: 'loading' | 'signed-out' | 'no-family' | 'error' }
  | { state: 'not-found' }
  | { state: 'ready'; view: FamilyCampaignView };

async function fetchCampaign(id: string): Promise<Load> {
  const r = await familyApi(`/campaigns/${id}`).catch(() => null);
  if (r?.status === 200) return { state: 'ready', view: r.body as FamilyCampaignView };
  if (r?.status === 404) return { state: 'not-found' };
  return { state: r?.status === 401 ? 'signed-out' : r?.status === 403 ? 'no-family' : 'error' };
}

const KIND: Record<string, string> = {
  meta: 'Title and summary',
  archetypes: 'Heroes',
  world: 'World',
  locations: 'Place',
  chapters: 'Chapter',
  npcs: 'Character',
  monsters: 'Monster',
  encounters: 'Fight',
  items: 'Item',
  clues: 'Clue',
  ending: 'Ending',
};

/** A section's label from its key and value: `chapters.0` → "Chapter 1: To the Cave". */
export function sectionLabel(key: string, value: unknown): string {
  const [kind, index] = key.split('.');
  const base = `${KIND[kind!] ?? kind}${index === undefined ? '' : ` ${Number(index) + 1}`}`;
  const v = value as { title?: unknown; name?: unknown } | null;
  const name = typeof v?.title === 'string' ? v.title : typeof v?.name === 'string' ? v.name : '';
  return index !== undefined && name ? `${base}: ${name}` : base;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const runParam = () => {
  const id = new URLSearchParams(window.location.search).get('run');
  return id && UUID.test(id) ? id : null;
};
const setRunParam = (campaignId: string, run: string | null) =>
  window.history.replaceState(null, '', `?campaign=${encodeURIComponent(campaignId)}${run ? `&run=${encodeURIComponent(run)}` : ''}`); // prettier-ignore

export function ApprovalPanel({ campaignId }: { campaignId: string }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [spoilers, setSpoilers] = useState<CampaignSpoilers | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [approved, setApproved] = useState(false);
  // Kept in memory only while the spoilers are open, to show the new version after a rewrite.
  const pin = useRef<string | null>(null);
  const following = useRef<string | null>(null);
  useEffect(() => () => void (following.current = null), []);

  async function fetchView(): Promise<FamilyCampaignView | null> {
    const l = await fetchCampaign(campaignId);
    setLoad(l);
    return l.state === 'ready' ? l.view : null;
  }

  /** Spoilers with the kept PIN; a refused one closes them (the PIN changed or locked meanwhile). */
  async function fetchSpoilers(p: string): Promise<boolean> {
    const r = await familyApi(`/campaigns/${campaignId}/spoilers`, { pin: p }).catch(() => null);
    if (r?.status === 200) {
      pin.current = p;
      setSpoilers(r.body as CampaignSpoilers);
      return true;
    }
    pin.current = null;
    setSpoilers(null);
    return false;
  }

  /** Follows a rewrite until it ends, then shows the new version. */
  async function follow(runId: string, label: string) {
    following.current = runId;
    setBusy(true);
    setRunParam(campaignId, runId);
    setMessage(`Rewriting ${label}… This takes a minute or two.`);
    for (let tries = 0; tries < POLL_TRIES && following.current === runId; tries++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (following.current !== runId) return;
      const r = await familyApi(`/generation-runs/${runId}`).catch(() => null);
      if (r?.status === 404) break;
      if (r?.status !== 200) continue;
      const run = r.body as FamilyGenerationRun;
      if (run.status === 'running') continue;
      setRunParam(campaignId, null);
      const view = await fetchView();
      if (pin.current) await fetchSpoilers(pin.current);
      setMessage(
        run.status === 'stored'
          ? `Rewritten. You’re looking at version ${view?.version ?? ''}.`
          : run.budget
            ? 'Your family’s QuestPal budget doesn’t have enough left to rewrite a part.'
            : run.status === 'paused'
              ? 'Rewriting is paused right now. Try again later.'
              : 'That part couldn’t be rewritten, so nothing changed. Try again, or approve the campaign as it is.', // prettier-ignore
      );
      setBusy(false);
      return;
    }
    if (following.current === runId) {
      setRunParam(campaignId, null);
      setMessage('Couldn’t check on the rewrite. Reload the page to see the newest version.');
      setBusy(false);
    }
  }

  useEffect(() => {
    void fetchCampaign(campaignId).then((l) => {
      setLoad(l);
      const run = l.state === 'ready' && runParam();
      if (run) void follow(run, 'a part');
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (load.state === 'not-found')
    return (
      <Panel className="account-done">
        <p role="alert">That campaign wasn’t found in your family’s campaigns.</p>
        <Link className="btn" href="/family/library">
          <Icon name="book" /> Open the family library
        </Link>
      </Panel>
    );
  if (load.state !== 'ready') return <NotReady load={load} retry={() => void fetchView()} />;
  const v = load.view;
  const draft = v.status === 'draft';

  async function showSpoilers(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const p = String(new FormData(e.currentTarget).get('pin'));
    if (!/^\d{4,8}$/.test(p)) return setMessage('A PIN is 4 to 8 digits.');
    setBusy(true);
    const r = await familyApi(`/campaigns/${campaignId}/spoilers`, { pin: p }).catch(() => null);
    setBusy(false);
    if (r?.status === 200) {
      pin.current = p;
      setSpoilers(r.body as CampaignSpoilers);
      setAsking(false);
      setMessage('');
    } else if (r?.status === 409 && errorOf(r) === 'no_pin')
      setMessage('Set a parent PIN on your family page first: spoilers are for grown-ups only.');
    else setMessage(pinMessage(r?.status, r?.body));
  }

  function hideSpoilers() {
    pin.current = null;
    setSpoilers(null);
    setMessage('');
  }

  async function rewrite(key: string, label: string) {
    setBusy(true);
    setMessage(`Starting to rewrite ${label}…`);
    const r = await familyApi(`/campaigns/${campaignId}/parts`, {
      part: key,
      version: spoilers?.version ?? v.version,
    }).catch(() => null);
    if (r?.status === 200) {
      const start = r.body as FamilyGenerationStart;
      if (start.status === 'running') return follow(start.runId, label);
      setMessage('Rewriting is paused right now. Try again later.');
    } else if (r?.status === 409 && errorOf(r) === 'generation_running')
      setMessage('A campaign is being made right now. Try again when it’s done.');
    else if (r?.status === 409 && errorOf(r) === 'stale_version') {
      await fetchView();
      if (pin.current) await fetchSpoilers(pin.current);
      setMessage('This campaign changed. Here is its newest version.');
    } else setMessage('Couldn’t start the rewrite. Try again in a moment.');
    setBusy(false);
  }

  async function approve() {
    setBusy(true);
    const r = await familyApi(`/campaigns/${campaignId}/approve`, { version: v.version }).catch(
      () => null,
    );
    setBusy(false);
    if (r?.status === 200) {
      setApproved(true);
      setMessage('');
      await fetchView();
    } else if (r?.status === 409) {
      await fetchView();
      if (pin.current) await fetchSpoilers(pin.current);
      setMessage(
        errorOf(r) === 'stale_version'
          ? 'This campaign changed. Look over its newest version, then approve it.'
          : 'This campaign is already approved.',
      );
    } else setMessage('Couldn’t approve. Try again in a moment.');
  }

  return (
    <>
      <Panel as="section" className="family-card" aria-labelledby="approval-title">
        <h2 id="approval-title">{v.title}</h2>
        <ul className="family-kid-meta">
          <li>{themeName(v.themeId)}</li>
          <li>{LENGTH_LABEL[v.length]}</li>
          <li>
            Ages {v.ageRange.min}–{v.ageRange.max}
          </li>
          <li>{v.chapters === 1 ? '1 chapter' : `${v.chapters} chapters`}</li>
        </ul>
        <p>{v.hook}</p>
        {v.scores && (
          <p className="account-help">
            Theme fit {v.scores.themeFit.toFixed(1)} / 5 · Age fit {v.scores.ageFit.toFixed(1)} / 5
          </p>
        )}
        <p className="account-help">
          {draft ? (
            <>
              <Icon name="lock" /> Draft, version {v.version}: approve it before it can be played.
            </>
          ) : (
            <>
              <Icon name="check" /> Approved, version {v.version}.
            </>
          )}
        </p>
      </Panel>

      <Panel as="section" className="family-card" aria-labelledby="approval-spoilers">
        <h2 id="approval-spoilers">Spoilers</h2>
        {!spoilers && !asking && (
          <>
            <p className="account-help">
              The whole story, with its secrets and surprises. Keep it from the players!
            </p>
            <Button icon="eyes" disabled={busy} onClick={() => setAsking(true)}>
              Show spoilers (grown-ups only)
            </Button>
          </>
        )}
        {asking && !spoilers && (
          <form className="account-form" onSubmit={showSpoilers}>
            <PinInput
              id="spoiler-pin"
              name="pin"
              label="Parent PIN"
              bad={false}
              autoComplete="off"
            />
            <Button type="submit" variant="primary" icon="eyes" loading={busy} disabled={busy}>
              Show spoilers
            </Button>
            <Button onClick={() => (setAsking(false), setMessage(''))} disabled={busy}>
              Cancel
            </Button>
          </form>
        )}
        {spoilers && (
          <>
            {draft && (
              <p className="account-help">
                Something you’d change? Rewrite that part: it takes a minute or two and uses a few
                cents of your family’s budget. The rest of the campaign stays as it is.
              </p>
            )}
            <Button icon="lock" onClick={hideSpoilers} disabled={busy}>
              Hide spoilers
            </Button>
            <div className="approval-sections">
              {spoilers.sections.map(({ key, value }) => {
                const label = sectionLabel(key, value);
                return (
                  <details key={key} className="approval-section">
                    <summary>{label}</summary>
                    <pre>{JSON.stringify(value, null, 2)}</pre>
                    {draft && isCampaignPart(key) && (
                      <Button
                        size="sm"
                        icon="repeat"
                        disabled={busy}
                        onClick={() => void rewrite(key, label)}
                      >
                        Rewrite this part
                      </Button>
                    )}
                  </details>
                );
              })}
            </div>
          </>
        )}
      </Panel>

      <p className="account-help" role="status">
        {message}
      </p>

      {draft ? (
        <div className="account-form">
          <p className="account-help">Approving puts it in your family library, ready to play.</p>
          <Button
            variant="primary"
            size="xl"
            icon="check"
            loading={busy}
            disabled={busy}
            onClick={() => void approve()}
          >
            Approve
          </Button>
        </div>
      ) : (
        <Panel className="account-done">
          {approved && <p role="status">Approved! It’s in your family library, ready to play.</p>}
          <Link className="btn btn-primary" href="/family/library">
            <Icon name="book" /> Open the family library
          </Link>
        </Panel>
      )}
    </>
  );
}
