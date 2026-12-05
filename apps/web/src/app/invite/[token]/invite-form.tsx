'use client';

import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@questpal/shared';
import { useState, type FormEvent } from 'react';
import { Button } from '../../../components/button';
import { authApi } from '../../../lib/auth-api';

export const LINK_DEAD =
  'This invite has expired or was already used. Ask the person who sent it for a new one.';
const RULE = `At least ${MIN_PASSWORD_LENGTH} characters.`;
const MESSAGES: Record<number, string> = {
  400: 'Check the email address and password, then try again.',
  409: 'That email already has a QuestPal account. Log in instead, or use another email.',
  410: LINK_DEAD,
};

/** Email and password; on success it signs in and opens /login, which shows the signed-in parent. */
export function InviteForm({ token }: { token: string }) {
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email')).trim();
    const password = String(form.get('password'));
    if (password.length < MIN_PASSWORD_LENGTH) return setProblem(RULE);
    if (password.length > MAX_PASSWORD_LENGTH)
      return setProblem(`At most ${MAX_PASSWORD_LENGTH} characters.`);
    if (password !== String(form.get('confirm')))
      return setProblem('The two passwords don’t match.');
    setProblem('');
    setError('');
    setBusy(true);
    const r = await fetch('/api/invites/redeem', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, email, password }),
    }).catch(() => null);
    if (r?.status === 201) {
      await authApi('sign-in/email', { email, password }).catch(() => null);
      // replace: the spent link leaves the history.
      return window.location.replace('/family');
    }
    setBusy(false);
    setError((r && MESSAGES[r.status]) ?? 'Something went wrong. Try again in a moment.');
  }

  return (
    <form className="account-form" onSubmit={submit} noValidate>
      <p className="account-help">
        Set the email and password your family will log in with. This link works once.
      </p>
      <div className="account-field">
        <label htmlFor="invite-email">Email</label>
        <input
          id="invite-email"
          name="email"
          type="email"
          className="field"
          autoComplete="username"
          inputMode="email"
          maxLength={254}
          required
        />
      </div>
      <div className="account-field">
        <label htmlFor="invite-password">Password</label>
        <input
          id="invite-password"
          name="password"
          type="password"
          className="field"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={MAX_PASSWORD_LENGTH}
          required
          aria-invalid={problem ? true : undefined}
          aria-describedby="invite-help"
        />
        <span
          id="invite-help"
          className={problem ? 'account-help account-error' : 'account-help'}
          role={problem ? 'alert' : undefined}
        >
          {problem || RULE}
        </span>
      </div>
      <div className="account-field">
        <label htmlFor="invite-confirm">Type it again</label>
        <input
          id="invite-confirm"
          name="confirm"
          type="password"
          className="field"
          autoComplete="new-password"
          required
          aria-invalid={problem ? true : undefined}
          aria-describedby="invite-help"
        />
      </div>
      <p className="account-error" role="alert">
        {error}
      </p>
      <Button type="submit" variant="primary" loading={busy}>
        Create account
      </Button>
    </form>
  );
}
