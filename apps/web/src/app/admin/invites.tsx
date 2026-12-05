'use client';
// /admin's parent invites (spec §4.3, F53): a single-use 7-day link for a new family, or for a
// family's second parent. The link is shown once: the database keeps only its hash.
import type { AdminFamily, AdminInvite } from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

async function post(familyId?: string): Promise<AdminInvite> {
  const r = await fetch('/api/admin/invites', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(familyId ? { familyId } : {}),
  });
  if (!r.ok) throw new Error();
  return (await r.json()) as AdminInvite;
}

export function Invites() {
  const [list, setList] = useState<AdminFamily[] | null>(null);
  const [made, setMade] = useState<AdminInvite | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    fetch('/api/admin/families', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AdminFamily[]>) : Promise.reject()))
      .then(setList, () => setMessage('Couldn’t load the families.'));
  }, []);

  async function make(familyId?: string) {
    setBusy(familyId ?? 'new');
    setMessage('Making a link…');
    try {
      setMade(await post(familyId));
      setMessage('');
    } catch {
      setMessage('Couldn’t make an invite. Try again.');
    }
    setBusy(null);
  }

  async function copy(url: string) {
    await navigator.clipboard.writeText(url).then(
      () => setMessage('Link copied.'),
      () => setMessage('Couldn’t copy. Select the link and copy it.'),
    );
  }

  return (
    <InvitesBody
      families={list}
      made={made}
      busy={busy}
      message={message}
      onMake={(id) => void make(id)}
      onCopy={(url) => void copy(url)}
    />
  );
}

export function InvitesBody({
  families,
  made,
  busy = null,
  message = '',
  onMake,
  onCopy,
}: {
  families: AdminFamily[] | null;
  made: AdminInvite | null;
  busy?: string | null;
  message?: string;
  onMake?: (familyId?: string) => void;
  onCopy?: (url: string) => void;
}) {
  const joining = made?.familyId && families?.find((f) => f.id === made.familyId);
  return (
    <section className="insp admin-card admin-invites" aria-labelledby="admin-invites">
      <h2 id="admin-invites" className="label">
        Parent invites
      </h2>
      <p className="admin-note">
        A link works once and for 7 days. It is shown only here, so copy it before you leave.
      </p>
      <Button
        loading={busy === 'new'}
        disabled={busy !== null && busy !== 'new'}
        onClick={() => onMake?.()}
      >
        Invite a new family
      </Button>
      <p className="admin-note" role="status">
        {message}
      </p>
      {made && (
        <div className="card admin-invite">
          <p className="admin-note">
            {joining
              ? `Second parent for ${joining.members.join(' and ') || joining.name}`
              : 'New family'}{' '}
            · valid until {day(made.expiresAt)}
          </p>
          <input
            className="field admin-invite-url"
            readOnly
            value={made.url}
            aria-label="Invite link"
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button size="sm" onClick={() => onCopy?.(made.url)}>
            Copy link
          </Button>
        </div>
      )}
      {families?.length === 0 && <p className="admin-note">No families yet.</p>}
      {families && families.length > 0 && (
        <ul className="admin-replays">
          {families.map((f) => (
            <li key={f.id} className="card admin-replay">
              <span>{f.members.join(', ') || f.name}</span>
              <Button
                size="sm"
                loading={busy === f.id}
                disabled={busy !== null && busy !== f.id}
                aria-label={`Invite second parent to ${f.members.join(' and ') || f.name}’s family`}
                onClick={() => onMake?.(f.id)}
              >
                Invite second parent
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
