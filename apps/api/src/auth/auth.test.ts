import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { eq } from 'drizzle-orm';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { user, verification } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { createAuth, SETUP_LINK_TTL_S, type AuthConfig } from './auth.js';
import { LOGIN_TRIES, LOGIN_WINDOW_MS, LoginLimits } from './auth.module.js';
import { createAdminLink } from './setup-link.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const tokenOf = (link: string) => link.split('#')[1]!;

describe('auth', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let ipSeq = 0;

  /** A JSON call as the browser makes it through the rewrite; each call from its own IP unless given. */
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.0.0.${++ipSeq}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

  async function signedIn(email: string): Promise<string> {
    const set = await call('auth/reset-password', {
      token: tokenOf(await createAdminLink(database.db, config, email)),
      newPassword: PASSWORD,
    });
    expect(set.status).toBe(200);
    const res = await call('auth/sign-in/email', { email, password: PASSWORD });
    expect(res.status).toBe(200);
    return cookieOf(res);
  }

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  it('the sign-up endpoint refuses and creates no user', async () => {
    const res = await call('auth/sign-up/email', {
      email: 'stranger@example.com',
      password: PASSWORD,
      name: 'Stranger',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    const rows = await database.db
      .select()
      .from(user)
      .where(eq(user.email, 'stranger@example.com'));
    expect(rows).toHaveLength(0);
  });

  it('admin routes are 401 without a session, 403 for a parent and 200 for an admin', async () => {
    expect((await call('admin/me')).status).toBe(401);
    expect((await call('ADMIN/me')).status).toBe(401);
    expect((await call('admin/me/')).status).toBe(401);
    expect(
      (await call('admin/me', undefined, { cookie: 'better-auth.session_token=forged' })).status,
    ).toBe(401);

    const parent = await signedIn('parent@example.com');
    await database.db
      .update(user)
      .set({ role: 'parent' })
      .where(eq(user.email, 'parent@example.com'));
    expect((await call('admin/me', undefined, { cookie: parent })).status).toBe(403);

    const admin = await signedIn('kim@example.com');
    const res = await call('admin/me', undefined, { cookie: admin });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'kim@example.com', role: 'admin' });
  });

  it('a user cannot give themself the admin role', async () => {
    const parent = await signedIn('sneaky@example.com');
    await database.db
      .update(user)
      .set({ role: 'parent' })
      .where(eq(user.email, 'sneaky@example.com'));
    await call('auth/update-user', { role: 'admin' }, { cookie: parent });
    const [row] = await database.db.select().from(user).where(eq(user.email, 'sneaky@example.com'));
    expect(row!.role).toBe('parent');
  });

  it('the setup link is single-use, valid 24 h and stored only as a hash', async () => {
    const before = Date.now();
    const link = await createAdminLink(database.db, config, 'setup@example.com');
    expect(link).toMatch(/^http:\/\/localhost:3000\/login\/setup#[\w-]{16,}$/);
    const token = tokenOf(link);

    const rows = await database.db.select().from(verification);
    expect(rows.some((r) => r.identifier.includes(token) || r.value.includes(token))).toBe(false);
    const expires = Math.max(...rows.map((r) => r.expiresAt.getTime()));
    expect(expires - before).toBeGreaterThanOrEqual(SETUP_LINK_TTL_S * 1000 - 5000);
    expect(expires - before).toBeLessThanOrEqual(SETUP_LINK_TTL_S * 1000 + 5000);

    const [created] = await database.db
      .select()
      .from(user)
      .where(eq(user.email, 'setup@example.com'));
    expect(created!.role).toBe('admin');

    expect((await call('auth/reset-password', { token, newPassword: PASSWORD })).status).toBe(200);
    const again = await call('auth/reset-password', {
      token,
      newPassword: 'another long password',
    });
    expect(again.status).toBe(400);
    // The first password stands.
    const res = await call('auth/sign-in/email', {
      email: 'setup@example.com',
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join('\n')).toMatch(/HttpOnly/i);
  });

  it('the server issues no reset links, for a known email or an unknown one alike', async () => {
    await createAdminLink(database.db, config, 'known@example.com');
    const known = await call('auth/request-password-reset', { email: 'known@example.com' });
    const unknown = await call('auth/request-password-reset', { email: 'unknown@example.com' });
    expect(known.status).toBe(400);
    expect([unknown.status, await unknown.json()]).toEqual([known.status, await known.json()]);
  });

  it('a short password is refused and leaves the link usable', async () => {
    const token = tokenOf(await createAdminLink(database.db, config, 'short@example.com'));
    expect((await call('auth/reset-password', { token, newPassword: 'short' })).status).toBe(400);
    expect((await call('auth/reset-password', { token, newPassword: PASSWORD })).status).toBe(200);
  });

  it('a 6th sign-in try for one email in 15 minutes is 429, whatever the IP', async () => {
    const token = tokenOf(await createAdminLink(database.db, config, 'locked@example.com'));
    await call('auth/reset-password', { token, newPassword: PASSWORD });
    const tries = () =>
      call('auth/sign-in/email', { email: 'LOCKED@example.com', password: 'wrong password!' });
    for (let i = 0; i < LOGIN_TRIES; i++) expect((await tries()).status).toBe(401);
    // Another spelling of the path counts against the same limit.
    const res = await call('auth/SIGN-IN/email/', {
      email: 'locked@example.com',
      password: 'wrong password!',
    });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'too_many_tries' });
    // The right password is refused too while the window lasts.
    const right = await call('auth/sign-in/email', {
      email: 'locked@example.com',
      password: PASSWORD,
    });
    expect(right.status).toBe(429);
  });

  it('a 6th sign-in try from one IP in 15 minutes is 429, whatever the email', async () => {
    const from = { 'x-forwarded-for': '192.0.2.7' };
    for (let i = 0; i < LOGIN_TRIES; i++)
      expect(
        (
          await call(
            'auth/sign-in/email',
            { email: `nobody${i}@example.com`, password: 'x'.repeat(12) },
            from,
          )
        ).status,
      ).toBe(401);
    const res = await call(
      'auth/sign-in/email',
      { email: 'other@example.com', password: 'x'.repeat(12) },
      from,
    );
    expect(res.status).toBe(429);
  });
});

describe('LoginLimits', () => {
  it('lets tries through again once the 15 minutes have passed', () => {
    let now = 0;
    const limits = new LoginLimits(() => new Date(now));
    for (let i = 0; i < LOGIN_TRIES; i++) limits.take('1.1.1.1', 'a@example.com');
    expect(() => limits.take('1.1.1.1', 'b@example.com')).toThrow();
    expect(() => limits.take('2.2.2.2', 'a@example.com')).toThrow();
    limits.take('2.2.2.2', 'b@example.com');
    now = LOGIN_WINDOW_MS + 1;
    expect(() => limits.take('1.1.1.1', 'a@example.com')).not.toThrow();
  });
});

describe('session cookie on the live origin', () => {
  it('is httpOnly, Secure and scoped to questpal.kimnejudne.dev', async () => {
    const database = await testDatabase();
    try {
      const live = { ...config, webOrigin: 'https://questpal.kimnejudne.dev' };
      const token = tokenOf(await createAdminLink(database.db, live, 'kim@example.com'));
      const auth = createAuth(database.db, live);
      await auth.api.resetPassword({ body: { token, newPassword: PASSWORD } });
      const { headers } = await auth.api.signInEmail({
        body: { email: 'kim@example.com', password: PASSWORD },
        returnHeaders: true,
      });
      const cookie = headers.getSetCookie().find((c) => c.includes('session_token'))!;
      expect(cookie).toMatch(/Domain=questpal\.kimnejudne\.dev/i);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/Secure/i);
    } finally {
      await database.close();
    }
  });
});
