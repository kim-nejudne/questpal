'use client';
// The table's lobby (F57): opening it makes or resumes the table session; the stream (straight to
// the API host) keeps the seats current and announces each join.
import type { PlayerEvent, SeatView, TableStreamEvent, TableView } from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/button';
import { Icon } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { familyApi } from '../../../lib/family-api';
import { seatsAfter, tableStreamUrl } from '../../../lib/table';
import { NotReady } from '../../family/family-panel';

type Load =
  | { state: 'loading' | 'signed-out' | 'no-family' | 'error' }
  | { state: 'missing' }
  | { state: 'ready'; table: TableView };

async function openTable(playthroughId: string): Promise<Load> {
  const r = await familyApi('/tables', { playthroughId }).catch(() => null);
  if (r?.status === 401) return { state: 'signed-out' };
  if (r?.status === 403) return { state: 'no-family' };
  if (r?.status === 404 || r?.status === 400) return { state: 'missing' };
  if (r?.status !== 201) return { state: 'error' };
  return { state: 'ready', table: r.body as TableView };
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { timeStyle: 'short' });

export function TableLobby({ playthroughId }: { playthroughId: string }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const retry = async () => setLoad(await openTable(playthroughId));

  useEffect(() => {
    void openTable(playthroughId).then(setLoad);
  }, [playthroughId]);

  if (load.state === 'missing')
    return (
      <Panel className="account-done">
        <h1>Table</h1>
        <p>This playthrough isn’t open for your family. Start or continue one from the library.</p>
        <Link className="btn btn-primary" href="/family/library">
          Family library
        </Link>
      </Panel>
    );
  if (load.state !== 'ready')
    return (
      <>
        <h1>Table</h1>
        <NotReady load={load} retry={retry} />
      </>
    );
  return <Lobby table={load.table} />;
}

function Lobby({ table }: { table: TableView }) {
  const [seats, setSeats] = useState<SeatView[]>(table.seats);
  const seatsNow = useRef(table.seats);
  const [notice, setNotice] = useState('');
  const [link, setLink] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [removing, setRemoving] = useState<number | null>(null);
  const [failed, setFailed] = useState('');

  const apply = (event: PlayerEvent) => {
    const next = seatsAfter(seatsNow.current, event);
    seatsNow.current = next.seats;
    setSeats(next.seats);
    if (next.notice) setNotice(next.notice);
  };

  useEffect(() => {
    const source = new EventSource(
      tableStreamUrl(process.env.NEXT_PUBLIC_API_ORIGIN ?? '', table.id),
      { withCredentials: true },
    );
    source.onopen = () => setLink('live');
    source.onerror = () => setLink('reconnecting');
    source.onmessage = (m: MessageEvent<string>) =>
      apply((JSON.parse(m.data) as TableStreamEvent).event);
    return () => source.close();
  }, [table.id]);

  async function remove(seatNo: number) {
    setFailed('');
    setRemoving(seatNo);
    const r = await fetch(`/api/family/tables/${table.id}/seats/${seatNo}`, { method: 'DELETE' }).catch(() => null); // prettier-ignore
    setRemoving(null);
    // 404: already free (removed from another screen, or the session ended).
    if (r?.status !== 204 && r?.status !== 404) return setFailed('Couldn’t remove that seat. Try again.'); // prettier-ignore
    apply({ type: 'seat_removed', seatNo });
  }

  return (
    <>
      <h1>{table.title}</h1>
      <p className="account-help">
        Session {table.sessionNo} ·{' '}
        {link === 'live' ? '● Live' : link === 'connecting' ? '○ Connecting…' : '○ Reconnecting…'}
      </p>
      <Panel as="section" className="family-card" aria-labelledby="table-join">
        <h2 id="table-join">
          <Icon name="mobile-phone" /> Join on your phone
        </h2>
        <p className="table-code" role="img" aria-label={`Code ${table.code.split('').join(' ')}`}>
          {table.code.split('').map((c, i) => (
            <span key={i}>{c}</span>
          ))}
        </p>
        <p className="account-help">
          Go to {window.location.host}/join and type the code. It works until{' '}
          {time(table.lobbyUntil)}.
        </p>
        <p role="status" className="table-notice">
          {notice ? (
            <>
              <Icon name="mobile-phone" /> {notice}
            </>
          ) : (
            <span className="account-help">Waiting for players…</span>
          )}
        </p>
      </Panel>
      <Panel as="section" className="family-card" aria-labelledby="table-seats">
        <h2 id="table-seats">Seats</h2>
        <ul className="family-kids">
          {seats.map((s) => {
            const label = `Seat ${s.seatNo}${s.name ? `: ${s.name}` : ''}`;
            return (
              <li key={s.seatNo} className="family-kid">
                <span className="family-kid-text">
                  <span className="family-label">{label}</span>
                  <span className="account-help">
                    {s.taken ? (
                      <>
                        <Icon name="check" /> Joined
                      </>
                    ) : (
                      '＋ Open'
                    )}
                  </span>
                </span>
                {s.taken && (
                  <Button
                    onClick={() => void remove(s.seatNo)}
                    loading={removing === s.seatNo}
                    disabled={removing !== null}
                    aria-label={`Remove ${label}`}
                  >
                    Remove
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {failed && (
          <p className="account-error" role="alert">
            {failed}
          </p>
        )}
      </Panel>
    </>
  );
}
