'use client';
// The TV's join card (DESIGN.md "Join card (TV)"): the QR of `/join/<code>#<token>`, "📱 Join on
// your phone", the code in gold tiles and the join URL while a typed code still works (DECISIONS
// 77: the lobby's first 30 minutes); after that only the QR joins. `big` is the lobby's version in
// the narration panel.
import { joinPath, type TableView } from '@questpal/shared';
import { useMemo } from 'react';
import { encode } from 'uqr';
import { Icon } from '../../../components/icon';

function Qr({ url }: { url: string }) {
  const { path, size } = useMemo(() => {
    const qr = encode(url, { ecc: 'M', border: 0 });
    const d = qr.data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))); // prettier-ignore
    return { path: d.join(''), size: qr.size };
  }, [url]);
  return (
    <svg className="tv-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code to join">
      <path d={path} />
    </svg>
  );
}

export function JoinCard({ table, now, big }: { table: TableView; now: number; big?: boolean }) {
  const origin = window.location.origin;
  const typed = table.status === 'lobby' && now < Date.parse(table.lobbyUntil);
  return (
    <section className={big ? 'tv-join tv-join-big' : 'panel tv-join'} aria-labelledby="tv-join">
      <Qr url={origin + joinPath(table.code, table.joinToken)} />
      <div>
        <h2 id="tv-join">
          <Icon name="mobile-phone" /> Join on your phone
        </h2>
        {typed ? (
          <>
            <p className="tv-code" role="img" aria-label={`Code ${table.code.split('').join(' ')}`}>
              {table.code.split('').map((c, i) => (
                <span key={i}>{c}</span>
              ))}
            </p>
            <p className="tv-muted">{window.location.host}/join</p>
          </>
        ) : (
          <p className="tv-muted">Scan the code with your phone’s camera.</p>
        )}
      </div>
    </section>
  );
}
