'use client';
// A hard delete (spec §10.2, F76): a destructive button with a text label, then a confirm step
// that says what goes, asking for the parent PIN when the family has set one (the API answers
// `pin_required`). DESIGN.md: destructive actions use the HP chip colors.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '../../components/button';
import { errorOf, familyApi } from '../../lib/family-api';
import { PinInput, pinMessage } from './family-panel';

export function DeleteButton({
  path,
  label,
  children,
  onDeleted,
}: {
  /** Under `/api/family`, e.g. `/kids/<id>`. */
  path: string;
  label: string;
  /** What the delete takes with it, in plain words. */
  children: ReactNode;
  onDeleted: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [needPin, setNeedPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const opener = useRef<HTMLButtonElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  const cancelled = useRef(false);
  // The confirm step takes focus, so a keyboard or screen reader user hears what will go; Cancel
  // gives it back to the button once that is rendered again.
  useEffect(() => {
    if (asking) warning.current?.focus();
    else if (cancelled.current) opener.current?.focus();
    cancelled.current = false;
  }, [asking]);
  // The PIN field takes focus when the API asks for it.
  useEffect(() => {
    if (needPin) document.getElementById('delete-pin')?.focus();
  }, [needPin]);

  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const pin = needPin ? String(new FormData(e.currentTarget).get('pin')) : undefined;
    if (pin !== undefined && !/^\d{4,8}$/.test(pin)) return setMessage('A PIN is 4 to 8 digits.');
    setBusy(true);
    const r = await familyApi(path, pin ? { pin } : {}, 'DELETE').catch(() => null);
    setBusy(false);
    if (r?.status === 204 || r?.status === 404) return onDeleted();
    if (r?.status === 403 && errorOf(r) === 'pin_required') {
      setNeedPin(true);
      return setMessage('Enter your parent PIN to delete.');
    }
    if (r?.status === 409 && errorOf(r) === 'table_open')
      return setMessage(
        'A session is still open at the table. End it there first, then try again.',
      );
    setMessage(r?.status === 403 || r?.status === 429 ? pinMessage(r.status, r.body) : 'Couldn’t delete it. Try again in a moment.'); // prettier-ignore
  }

  function cancel() {
    setAsking(false);
    setMessage('');
    cancelled.current = true;
  }

  if (!asking)
    return (
      <Button
        ref={opener}
        icon="wastebasket"
        className="btn-delete"
        onClick={() => setAsking(true)}
      >
        {label}
      </Button>
    );
  return (
    <form className="panel family-notice delete-confirm" onSubmit={confirm}>
      <p ref={warning} tabIndex={-1}>
        <strong>{children}</strong> It can’t be undone.
      </p>
      {needPin && (
        <PinInput
          id="delete-pin"
          name="pin"
          label="Parent PIN to delete"
          bad={false}
          autoComplete="off"
        />
      )}
      <p className="account-error" role="status">
        {message}
      </p>
      <Button type="submit" icon="wastebasket" className="btn-delete" loading={busy}>
        {busy ? 'Deleting…' : 'Delete forever'}
      </Button>
      <Button onClick={cancel} disabled={busy}>
        Cancel
      </Button>
    </form>
  );
}
