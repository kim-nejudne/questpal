'use client';

import { MIN_PASSWORD_LENGTH } from '@questpal/shared';
import Link from 'next/link';
import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { Button } from '../../../components/button';
import { Panel } from '../../../components/panel';
import { authApi, errorCode } from '../../../lib/auth-api';

const LINK_DEAD = 'This link has expired or was already used. Ask the site admin for a new one.';
// A link pasted into this tab while it is open changes only the fragment.
const onHashChange = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const RULE = `At least ${MIN_PASSWORD_LENGTH} characters.`;

export function SetupForm() {
  // undefined while server-rendered; the fragment is read only in the browser.
  const token = useSyncExternalStore(
    onHashChange,
    () => window.location.hash.slice(1) || null,
    () => undefined,
  );
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password'));
    if (password.length < MIN_PASSWORD_LENGTH) return setProblem(RULE);
    if (password !== String(form.get('confirm')))
      return setProblem('The two passwords don’t match.');
    setProblem('');
    setError('');
    setBusy(true);
    const r = await authApi('reset-password', { token, newPassword: password }).catch(() => null);
    setBusy(false);
    if (r?.status === 200) {
      // The token is spent; drop it from the address bar and history.
      history.replaceState(null, '', window.location.pathname);
      return setDone(true);
    }
    const code = r && errorCode(r);
    if (code === 'INVALID_TOKEN') return setError(LINK_DEAD);
    if (code === 'PASSWORD_TOO_SHORT') return setProblem(RULE);
    setError('Something went wrong. Try again in a moment.');
  }

  if (done)
    return (
      <Panel className="account-done">
        <p role="status">Your password is set.</p>
        <Link className="btn btn-primary" href="/login">
          Log in
        </Link>
      </Panel>
    );

  // `done` first: a set password drops the token from the URL.
  if (token === undefined) return <p className="account-help">Checking…</p>;
  if (token === null) return <p className="account-error">{LINK_DEAD}</p>;

  return (
    <form className="account-form" onSubmit={submit} noValidate>
      <div className="account-field">
        <label htmlFor="setup-password">New password</label>
        <input
          id="setup-password"
          name="password"
          type="password"
          className="field"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
          aria-invalid={problem ? true : undefined}
          aria-describedby="setup-help"
        />
        <span
          id="setup-help"
          className={problem ? 'account-help account-error' : 'account-help'}
          role={problem ? 'alert' : undefined}
        >
          {problem || RULE}
        </span>
      </div>
      <div className="account-field">
        <label htmlFor="setup-confirm">Type it again</label>
        <input
          id="setup-confirm"
          name="confirm"
          type="password"
          className="field"
          autoComplete="new-password"
          required
          aria-invalid={problem ? true : undefined}
          aria-describedby="setup-help"
        />
      </div>
      <p className="account-error" role="alert">
        {error}
      </p>
      <Button type="submit" variant="primary" loading={busy}>
        Set password
      </Button>
    </form>
  );
}
