'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/button';
import { Panel } from '../../components/panel';
import { authApi, currentUser, type SignedIn } from '../../lib/auth-api';

const MESSAGES: Record<number, string> = {
  400: 'Check the email address and try again.',
  401: 'That email and password don’t match.',
  429: 'Too many tries. Wait 15 minutes, then try again.',
};

/**
 * Signed out: the email and password form; a parent who signs in goes to /family. Signed in: who
 * is signed in, a link to /admin or /family, and Log out (no redirect, so Log out stays reachable).
 */
export function LoginForm() {
  const router = useRouter();
  const [user, setUser] = useState<SignedIn | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void currentUser().then(setUser);
  }, []);

  async function signIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    const r = await authApi('sign-in/email', {
      email: String(form.get('email')).trim(),
      password: String(form.get('password')),
    }).catch(() => null);
    setBusy(false);
    if (r?.status === 200) {
      const signedIn = await currentUser();
      // A parent goes straight to the dashboard; an admin stays here (DECISIONS 59).
      if (signedIn?.role === 'parent') return router.push('/family');
      return setUser(signedIn);
    }
    setError((r && MESSAGES[r.status]) ?? 'Something went wrong. Try again in a moment.');
  }

  async function signOut() {
    setBusy(true);
    await authApi('sign-out', {}).catch(() => null);
    setBusy(false);
    setUser(await currentUser());
  }

  // Checking the session: keep the space without flashing the form.
  if (user === undefined) return <p className="account-help">Checking…</p>;

  if (user)
    return (
      <Panel className="account-done">
        <p role="status">
          You’re signed in as <strong>{user.email}</strong>
          {user.role === 'admin' ? ' (admin)' : ''}.
        </p>
        {user.role === 'admin' ? (
          <Link className="btn btn-primary" href="/admin">
            Open admin
          </Link>
        ) : (
          <Link className="btn btn-primary" href="/family">
            Open your family
          </Link>
        )}
        <Button onClick={signOut} loading={busy}>
          Log out
        </Button>
      </Panel>
    );

  return (
    <form className="account-form" onSubmit={signIn}>
      <p className="account-help">QuestPal families join by invite. There is no sign-up.</p>
      <div className="account-field">
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          name="email"
          type="email"
          className="field"
          autoComplete="username"
          inputMode="email"
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'login-error' : undefined}
        />
      </div>
      <div className="account-field">
        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          name="password"
          type="password"
          className="field"
          autoComplete="current-password"
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'login-error' : undefined}
        />
      </div>
      <p id="login-error" className="account-error" role="alert">
        {error}
      </p>
      <Button type="submit" variant="primary" loading={busy}>
        Log in
      </Button>
    </form>
  );
}
