'use client';
// `/family/transcripts` (spec §10.2, F76): each adventure with its heroes, sessions and flags; one
// adventure's sessions (the kids' recap, the grown-ups' log behind a disclosure, the transcript),
// its safety flags as codes, the export (Markdown or JSON, once a minute) and its hard delete.
// Model text renders as text nodes only.
import type {
  ExportFormat,
  PlaythroughTranscript,
  TranscriptFlag,
  TranscriptHero,
  TranscriptList,
  TranscriptSummary,
} from '@questpal/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '../../../components/button';
import { Icon } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { familyApi } from '../../../lib/family-api';
import { DeleteButton } from '../delete-button';
import { NotReady } from '../family-panel';
import { themeName } from '../library/library-panel';

type Load<T> =
  | { state: 'loading' | 'signed-out' | 'no-family' | 'error' }
  | { state: 'missing' }
  | { state: 'ready'; view: T };

async function fetchView<T>(path: string): Promise<Load<T>> {
  const r = await familyApi(path).catch(() => null);
  if (r?.status === 401) return { state: 'signed-out' };
  if (r?.status === 403) return { state: 'no-family' };
  if (r?.status === 404) return { state: 'missing' };
  if (r?.status !== 200) return { state: 'error' };
  return { state: 'ready', view: r.body as T };
}

const date = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }); // prettier-ignore
const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); // prettier-ignore
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function Missing() {
  return (
    <Panel className="account-done">
      <p role="alert">We couldn’t find that adventure in your family.</p>
    </Panel>
  );
}

export function TranscriptsPanel() {
  const [load, setLoad] = useState<Load<TranscriptList>>({ state: 'loading' });
  const retry = async () => setLoad(await fetchView<TranscriptList>('/transcripts'));
  useEffect(() => {
    void fetchView<TranscriptList>('/transcripts').then(setLoad);
  }, []);

  if (load.state === 'missing') return <Missing />;
  if (load.state !== 'ready') return <NotReady load={load} retry={retry} />;
  const list = load.view.playthroughs;
  if (list.length === 0)
    return (
      <Panel className="account-done">
        <p>No adventures yet. Their transcripts appear here once you start one.</p>
        <Link className="btn" href="/family/library">
          <Icon name="book" /> Family library
        </Link>
      </Panel>
    );
  return (
    <ul className="library-list">
      {list.map((p) => (
        <li key={p.id}>
          <Panel as="article" className="family-card library-card" aria-labelledby={`t-${p.id}`}>
            <Summary t={p} titleId={`t-${p.id}`} />
            <Link
              className="btn"
              href={`/family/transcripts?playthrough=${p.id}`}
              aria-describedby={`t-${p.id}`}
            >
              <Icon name="scroll" /> Read the transcript
            </Link>
          </Panel>
        </li>
      ))}
    </ul>
  );
}

function Summary({ t, titleId }: { t: TranscriptSummary; titleId: string }) {
  return (
    <>
      <h2 id={titleId}>{t.title}</h2>
      <ul className="family-kid-meta account-help">
        <li>{themeName(t.themeId)}</li>
        <li>Started {date(t.startedAt)}</li>
        <li>{t.status === 'finished' ? 'Finished' : 'In progress'}</li>
      </ul>
      <p>
        {plural(t.sessionCount, 'session')} · {plural(t.flagCount, 'safety flag')}
      </p>
      {t.heroes.length > 0 && (
        <ul className="transcript-list">
          {t.heroes.map((h) => (
            <li key={h.id}>
              <HeroLine h={h} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function HeroLine({ h }: { h: TranscriptHero }) {
  const who = h.isCompanion ? 'companion' : h.kid;
  return (
    <>
      <strong>{h.name}</strong>
      {who && ` (${who})`} · {h.className}, level {h.level} · HP {h.hpNow}/{h.hpMax} · gold {h.gold}{' '}
      · Hero Tokens {h.tokens}
    </>
  );
}

const FLAG_KIND: Record<TranscriptFlag['kind'], string> = {
  input: 'Words held back',
  name: 'Name held back',
  output: 'DM reply rewritten',
};

export function TranscriptView({ id }: { id: string }) {
  const router = useRouter();
  const [load, setLoad] = useState<Load<PlaythroughTranscript>>({ state: 'loading' });
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [message, setMessage] = useState('');
  const path = `/transcripts/${encodeURIComponent(id)}`;
  const retry = async () => setLoad(await fetchView<PlaythroughTranscript>(path));
  useEffect(() => {
    void fetchView<PlaythroughTranscript>(path).then(setLoad);
  }, [path]);

  if (load.state === 'missing') return <Missing />;
  if (load.state !== 'ready') return <NotReady load={load} retry={retry} />;
  const t = load.view;

  async function download(format: ExportFormat) {
    setBusy(format);
    setMessage('');
    const res = await fetch(`/api/family${path}/export/${format}`, { cache: 'no-store' }).catch(() => null); // prettier-ignore
    setBusy(null);
    if (res?.status === 429) {
      const b = (await res.json().catch(() => null)) as { retryAfterS?: number } | null;
      return setMessage(`One download a minute. Try again in ${b?.retryAfterS ?? 60} seconds.`);
    }
    if (res?.status !== 200) return setMessage('Couldn’t download it. Try again in a moment.');
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name ?? `questpal.${format}`;
    a.click();
    URL.revokeObjectURL(url);
    setMessage('Downloaded.');
  }

  return (
    <>
      <Panel as="section" className="family-card" aria-labelledby="t-title">
        <Summary t={t} titleId="t-title" />
      </Panel>
      <TranscriptBody t={t} />
      <Panel as="section" className="family-card" aria-labelledby="t-export">
        <h2 id="t-export">Download</h2>
        <p className="account-help">
          The heroes, every session’s log and recap, the transcript and the flags. One download a
          minute.
        </p>
        <div className="transcript-export">
          <Button
            icon="memo"
            loading={busy === 'md'}
            disabled={busy !== null}
            onClick={() => void download('md')}
          >
            Markdown
          </Button>
          <Button
            icon="memo"
            loading={busy === 'json'}
            disabled={busy !== null}
            onClick={() => void download('json')}
          >
            JSON
          </Button>
        </div>
        <p className="account-help" role="status">
          {message}
        </p>
      </Panel>
      <Panel as="section" className="family-card" aria-labelledby="t-delete">
        <h2 id="t-delete">Delete this adventure</h2>
        <DeleteButton
          path={`/playthroughs/${encodeURIComponent(id)}`}
          label="Delete adventure"
          onDeleted={() => router.push('/family/transcripts')}
        >
          This deletes {t.title} for everyone at the table: its heroes, sessions, transcript, recaps
          and memories.
        </DeleteButton>
      </Panel>
    </>
  );
}

/** The sessions (recap, grown-up log, transcript) and the flags as codes. */
export function TranscriptBody({ t }: { t: PlaythroughTranscript }) {
  return (
    <>
      {t.sessions.length === 0 && (
        <Panel className="account-done">
          <p>No sessions yet. The transcript starts when the table plays.</p>
        </Panel>
      )}
      {t.sessions.map((s) => (
        <Panel
          key={s.sessionNo}
          as="section"
          className="family-card"
          aria-labelledby={`s-${s.sessionNo}`}
        >
          <h2 id={`s-${s.sessionNo}`}>
            Session {s.sessionNo} · {date(s.startedAt)}
          </h2>
          {s.kidRecap && (
            <p>
              <span className="family-label">Last time on… </span>
              {s.kidRecap}
            </p>
          )}
          {s.parentLog ? (
            <details className="approval-section">
              <summary>Grown-up log (has spoilers)</summary>
              <pre>{s.parentLog}</pre>
            </details>
          ) : (
            <p className="account-help">
              {s.endedAt
                ? 'No session log for this session.'
                : 'The session log comes when the session ends.'}
            </p>
          )}
          {s.turns.length === 0 ? (
            <p className="account-help">Nothing was played this session.</p>
          ) : (
            <ol className="transcript-turns" aria-label={`Session ${s.sessionNo} transcript`}>
              {s.turns.map((turn, i) => (
                <li key={i} className="transcript-turn">
                  {turn.actions.map((a, j) => (
                    <p key={j}>
                      <strong>{a.hero}:</strong> {a.text}
                    </p>
                  ))}
                  <p className="transcript-dm">
                    <strong>DM:</strong> {turn.narration}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      ))}
      <Panel as="section" className="family-card" aria-labelledby="t-flags">
        <h2 id="t-flags">Safety flags</h2>
        {t.flags.length === 0 ? (
          <p className="account-help">None: nothing was held back.</p>
        ) : (
          <>
            <p className="account-help">
              What the safety check held back. The words themselves are never kept.
            </p>
            <ul className="transcript-list">
              {t.flags.map((f, i) => (
                <li key={i}>
                  {when(f.at)} · {FLAG_KIND[f.kind]}: {f.verdict.replace(/-/g, ' ')}
                  {f.hero && ` · ${f.hero}`}
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
    </>
  );
}
