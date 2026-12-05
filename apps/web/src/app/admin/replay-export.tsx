'use client';
// /admin's replay export (spec §9.5, DECISIONS 60): a finished demo session from the last 24 h as the
// replay file the landing clip and `/demo/paused` play. Kim commits it as public/replays/demo.json (A10).
import type { AdminDemoSession, DemoExport } from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button';
import { buildReplay } from '../../lib/replay';

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Saves the file through a temporary link: no server round trip, nothing stored. */
export function download(json: string, name = 'demo.json') {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url)); // after the click has started the download
}

export function ReplayExport() {
  const [sessions, setSessions] = useState<AdminDemoSession[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    fetch('/api/admin/demo-sessions', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AdminDemoSession[]>) : Promise.reject()))
      .then(setSessions, () => setMessage('Couldn’t load the finished sessions.'));
  }, []);

  async function exportOne(id: string) {
    setBusy(id);
    setMessage('Exporting…');
    try {
      const r = await fetch(`/api/admin/demo-sessions/${id}`, { cache: 'no-store' });
      if (!r.ok) throw new Error();
      download(`${JSON.stringify(buildReplay((await r.json()) as DemoExport), null, 2)}\n`);
      setMessage('Saved demo.json.');
    } catch {
      setMessage('Couldn’t export that session. Try again.');
    }
    setBusy(null);
  }

  return (
    <section className="insp admin-card" aria-labelledby="admin-replays">
      <h2 id="admin-replays" className="label">
        Demo replays
      </h2>
      <p className="admin-note">
        Finished sessions from the last 24 hours. Export one as the replay for the landing clip and
        the paused page.
      </p>
      {sessions?.length === 0 && <p className="admin-note">No finished sessions yet.</p>}
      {sessions && sessions.length > 0 && (
        <ul className="admin-replays">
          {sessions.map((s) => (
            <li key={s.id} className="card admin-replay">
              <span>
                {s.oneShotId} · {s.turns} {s.turns === 1 ? 'turn' : 'turns'} · {when(s.endedAt)}
              </span>
              <Button
                size="sm"
                loading={busy === s.id}
                disabled={busy !== null && busy !== s.id}
                aria-label={`Export the ${s.oneShotId} session from ${when(s.endedAt)}`}
                onClick={() => void exportOne(s.id)}
              >
                Export
              </Button>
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
