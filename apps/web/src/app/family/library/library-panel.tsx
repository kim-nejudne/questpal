'use client';
// `/family/library` (spec §4.4, F55): library campaigns plus the family's own as cards, filtered by
// theme, length and age, with status badges, Start new playthrough and Continue.
import {
  CAMPAIGN_LENGTHS,
  THEMES,
  filterLibrary,
  type AgeGroupId,
  type CampaignLength,
  type LibraryCard,
  type LibraryFilter,
  type LibraryStatus,
  type LibraryView,
  type ThemeId,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '../../../components/button';
import { Icon, type IconName } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { familyApi } from '../../../lib/family-api';
import { DeleteButton } from '../delete-button';
import { NotReady } from '../family-panel';
import { AGE_LABEL } from '../kid-fields';

type Load =
  | { state: 'loading' | 'signed-out' | 'no-family' | 'error' }
  | { state: 'ready'; view: LibraryView };

async function fetchLibrary(): Promise<Load> {
  const r = await familyApi('/library').catch(() => null);
  if (r?.status === 401) return { state: 'signed-out' };
  if (r?.status === 403) return { state: 'no-family' };
  if (r?.status !== 200) return { state: 'error' };
  return { state: 'ready', view: r.body as LibraryView };
}

export const LENGTH_LABEL: Record<CampaignLength, string> = { 'one-shot': 'One-shot', short: 'Short', full: 'Full campaign' }; // prettier-ignore
const STATUS: Record<LibraryStatus, { icon: IconName; label: string }> = {
  draft: { icon: 'writing-hand', label: 'Draft' },
  approved: { icon: 'check', label: 'Approved' },
  'in-progress': { icon: 'map', label: 'In progress' },
};
export const themeName = (id: string) => THEMES[id as ThemeId]?.name ?? id;
const started = (iso: string) =>
  new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); // prettier-ignore

export function LibraryPanel() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [filter, setFilter] = useState<LibraryFilter>({});
  const refresh = async () => setLoad(await fetchLibrary());

  useEffect(() => {
    void fetchLibrary().then(setLoad);
  }, []);

  if (load.state !== 'ready') return <NotReady load={load} retry={refresh} />;
  const all = load.view.campaigns;
  if (all.length === 0)
    return (
      <Panel className="account-done">
        <p>No campaigns yet. New adventures appear here once they are approved.</p>
      </Panel>
    );
  const shown = filterLibrary(all, filter);
  return (
    <>
      <Filters cards={all} filter={filter} onChange={setFilter} />
      <p className="account-help" role="status">
        {shown.length === all.length
          ? `${all.length} ${all.length === 1 ? 'campaign' : 'campaigns'}`
          : `${shown.length} of ${all.length} campaigns match`}
      </p>
      {shown.length === 0 ? (
        <Panel className="account-done">
          <p>No campaigns match these filters.</p>
          <Button onClick={() => setFilter({})}>Show all</Button>
        </Panel>
      ) : (
        <ul className="library-list">
          {shown.map((c) => (
            <CampaignCard key={c.id} card={c} onStarted={refresh} />
          ))}
        </ul>
      )}
    </>
  );
}

function Filters({
  cards,
  filter,
  onChange,
}: {
  cards: LibraryCard[];
  filter: LibraryFilter;
  onChange: (f: LibraryFilter) => void;
}) {
  const themes = [...new Set(cards.map((c) => c.themeId))];
  return (
    <Panel as="section" className="family-card library-filters" aria-labelledby="library-filters">
      <h2 id="library-filters">Filters</h2>
      <Select
        id="filter-theme"
        label="Theme"
        value={filter.themeId}
        options={themes.map((t) => [t, themeName(t)])}
        onChange={(themeId) => onChange({ ...filter, themeId })}
      />
      <Select
        id="filter-length"
        label="Length"
        value={filter.length}
        options={CAMPAIGN_LENGTHS.map((l) => [l, LENGTH_LABEL[l]])}
        onChange={(length) => onChange({ ...filter, length: length as CampaignLength })}
      />
      <Select
        id="filter-age"
        label="Ages"
        value={filter.ageGroup}
        options={(Object.keys(AGE_LABEL) as AgeGroupId[]).map((a) => [a, AGE_LABEL[a]])}
        onChange={(ageGroup) => onChange({ ...filter, ageGroup: ageGroup as AgeGroupId })}
      />
    </Panel>
  );
}

function Select({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string | undefined;
  options: [string, string][];
  onChange: (v: string | undefined) => void;
}) {
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="field"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">All</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

export function CampaignCard({
  card,
  onStarted,
}: {
  card: LibraryCard;
  onStarted: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const status = STATUS[card.status];
  const titleId = `campaign-${card.id}`;

  async function start() {
    setBusy(true);
    setMessage('');
    const r = await familyApi(`/library/${card.id}/start`, {}).catch(() => null);
    setBusy(false);
    setFailed(r?.status !== 201);
    if (r?.status !== 201) return setMessage('Couldn’t start it. Try again in a moment.');
    setMessage('Started! Continue opens it on the table device.');
    return onStarted();
  }

  return (
    <li>
      <Panel as="article" className="family-card library-card" aria-labelledby={titleId}>
        <div className="library-card-head">
          <h2 id={titleId}>{card.title}</h2>
          <span className={`library-badge library-badge-${card.status}`}>
            <Icon name={status.icon} /> {status.label}
          </span>
        </div>
        <ul className="family-kid-meta account-help">
          <li>{themeName(card.themeId)}</li>
          <li>{LENGTH_LABEL[card.length]}</li>
          <li>
            Ages {card.ageRange.min}–{card.ageRange.max}
          </li>
        </ul>
        <p className="account-help">
          {card.source === 'library' ? 'From the QuestPal library' : 'Made by your family'}
        </p>
        <p>{card.hook}</p>
        {card.status === 'draft' ? (
          <>
            <p className="account-help">
              <Icon name="lock" /> A draft: approve it before it can be played.
            </p>
            <Link
              className="btn"
              href={`/family/generate?campaign=${encodeURIComponent(card.id)}`}
              aria-describedby={titleId}
            >
              <Icon name="eyes" /> Look it over and approve
            </Link>
          </>
        ) : (
          <Button
            variant="primary"
            icon="sparkles"
            loading={busy}
            onClick={() => void start()}
            aria-describedby={titleId}
          >
            Start new playthrough
          </Button>
        )}
        {card.playthroughs.map((p) => (
          <Link
            key={p.id}
            className="btn library-continue"
            href={`/table/${p.id}`}
            aria-describedby={titleId}
          >
            <Icon name="book" />
            <span>
              Continue <small>started {started(p.startedAt)}</small>
            </span>
          </Link>
        ))}
        <p className={failed ? 'account-error' : 'account-help'} role="status">
          {message}
        </p>
        {card.source === 'family' && (
          <DeleteButton
            path={`/campaigns/${encodeURIComponent(card.id)}`}
            label="Delete campaign"
            onDeleted={() => void onStarted()}
          >
            This deletes {card.title} and every adventure played from it, with their transcripts.
          </DeleteButton>
        )}
      </Panel>
    </li>
  );
}
