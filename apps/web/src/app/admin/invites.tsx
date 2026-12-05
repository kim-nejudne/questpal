'use client';
// /admin's parent invites (spec §4.3, F53): a single-use 7-day link for a new family, or for a
// family's second parent. The link is shown once: the database keeps only its hash. F78 lists every
// invite with its state, and an unused one can be revoked.
import type { AdminFamily, AdminInvite, AdminInviteRow } from '@questpal/shared';
import { useEffect, useRef, useState } from 'react';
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
  const [sent, setSent] = useState<AdminInviteRow[] | null>(null);
  const [made, setMade] = useState<AdminInvite | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const loadSent = () =>
    fetch('/api/admin/invites', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AdminInviteRow[]>) : Promise.reject()))
      .then(setSent, () => setMessage('Couldn’t load the invites.'));

  useEffect(() => {
    fetch('/api/admin/families', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AdminFamily[]>) : Promise.reject()))
      .then(setList, () => setMessage('Couldn’t load the families.'));
    void loadSent();
  }, []);

  async function revoke(id: string) {
    setBusy(id);
    setMessage('Revoking…');
    const r = await fetch(`/api/admin/invites/${id}`, { method: 'DELETE', cache: 'no-store' }).catch(() => null); // prettier-ignore
    setMessage(
      r?.status === 204
        ? 'Invite revoked. Its link no longer works.'
        : r?.status === 404
          ? 'That invite was already gone.'
          : r?.status === 409
            ? 'That invite was already used.'
            : 'Couldn’t revoke it. Try again.',
    );
    if (made && r?.status === 204 && sent?.[0]?.id === id) setMade(null);
    await loadSent();
    setBusy(null);
  }

  async function make(familyId?: string) {
    setBusy(familyId ?? 'new');
    setMessage('Making a link…');
    try {
      setMade(await post(familyId));
      setMessage('');
      void loadSent();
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
      sent={sent}
      made={made}
      busy={busy}
      message={message}
      onMake={(id) => void make(id)}
      onCopy={(url) => void copy(url)}
      onRevoke={(id) => void revoke(id)}
    />
  );
}

const STATUS: Record<AdminInviteRow['status'], string> = {
  pending: 'Waiting',
  used: 'Used',
  expired: 'Expired',
};

export function InvitesBody({
  families,
  sent = null,
  made,
  busy = null,
  message = '',
  onMake,
  onCopy,
  onRevoke,
}: {
  families: AdminFamily[] | null;
  sent?: AdminInviteRow[] | null;
  made: AdminInvite | null;
  busy?: string | null;
  message?: string;
  onMake?: (familyId?: string) => void;
  onCopy?: (url: string) => void;
  onRevoke?: (id: string) => void;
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
      <h3 className="label admin-subhead">Sent invites</h3>
      {sent === null && <p className="admin-note">Loading…</p>}
      {sent?.length === 0 && <p className="admin-note">No invites yet.</p>}
      {sent && sent.length > 0 && (
        <ul className="admin-replays">
          {sent.map((i) => (
            <SentInvite key={i.id} invite={i} busy={busy} onRevoke={onRevoke} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SentInvite({
  invite: i,
  busy,
  onRevoke,
}: {
  invite: AdminInviteRow;
  busy: string | null;
  onRevoke?: (id: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  const cancelled = useRef(false);
  // The confirm step takes focus; Cancel gives it back to Revoke (as the family DeleteButton does).
  useEffect(() => {
    if (asking) warning.current?.focus();
    else if (cancelled.current) opener.current?.focus();
    cancelled.current = false;
  }, [asking]);

  const who = i.family
    ? `Second parent for ${i.family.members.join(' and ') || 'a family'}`
    : 'New family';
  const until = i.status === 'used' ? `used ${day(i.usedAt!)}` : `until ${day(i.expiresAt)}`;
  return (
    <li className="card admin-replay">
      <span>
        {who} · {STATUS[i.status]} · sent {day(i.createdAt)} · {until}
      </span>
      {i.status === 'pending' && !asking && (
        <Button
          ref={opener}
          size="sm"
          disabled={busy !== null}
          aria-label={`Revoke the invite sent ${day(i.createdAt)}: ${who}`}
          onClick={() => setAsking(true)}
        >
          Revoke
        </Button>
      )}
      {i.status === 'pending' && asking && (
        <div className="admin-confirm">
          <p ref={warning} tabIndex={-1} className="admin-note">
            Revoke this link? Whoever has it can no longer join. It can’t be undone.
          </p>
          <Button
            size="sm"
            className="btn-delete"
            loading={busy === i.id}
            disabled={busy !== null && busy !== i.id}
            onClick={() => onRevoke?.(i.id)}
          >
            Yes, revoke
          </Button>
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={() => {
              cancelled.current = true;
              setAsking(false);
            }}
          >
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}
