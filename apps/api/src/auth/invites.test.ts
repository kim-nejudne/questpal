import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AdminFamily, AdminInvite } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { campaigns, families, familyMembers, invites, user } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import type { AuthConfig } from './auth.js';
import { createAdminLink } from './setup-link.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const tokenOf = (url: string) => url.split('/invite/')[1]!;

describe('invites', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let admin: string;
  let ipSeq = 0;

  const call = (path: string, body?: unknown, cookie?: string) =>
    fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.1.0.${++ipSeq}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  const invite = async (familyId?: string) => {
    const res = await call('admin/invites', familyId ? { familyId } : {}, admin);
    expect(res.status).toBe(201);
    return (await res.json()) as AdminInvite;
  };
  const redeem = (url: string, email: string, password = PASSWORD) =>
    call('invites/redeem', { token: tokenOf(url), email, password });
  const familyOf = async (email: string) => {
    const [row] = await database.db
      .select({ familyId: familyMembers.familyId })
      .from(familyMembers)
      .innerJoin(user, eq(user.id, familyMembers.userId))
      .where(eq(user.email, email));
    return row?.familyId;
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    expect(
      (await call('auth/reset-password', { token: link.split('#')[1], newPassword: PASSWORD }))
        .status,
    ).toBe(200);
    admin = cookieOf(
      await call('auth/sign-in/email', { email: 'kim@example.com', password: PASSWORD }),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('only an admin makes invites or lists families', async () => {
    expect((await call('admin/invites', {})).status).toBe(401);
    expect((await call('admin/families')).status).toBe(401);
    expect(await database.db.select().from(invites)).toHaveLength(0);
  });

  it('a link is valid 7 days and stored only as a hash', async () => {
    const before = Date.now();
    const made = await invite();
    expect(made.url).toMatch(/^http:\/\/localhost:3000\/invite\/[\w-]{43}$/);
    expect(made.familyId).toBeNull();
    const days = (Date.parse(made.expiresAt) - before) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
    const rows = await database.db.select().from(invites);
    expect(JSON.stringify(rows)).not.toContain(tokenOf(made.url));
  });

  it('a redeemed invite creates a parent and a family, signs in, and is single use', async () => {
    const made = await invite();
    const res = await redeem(made.url, ' Ana@Example.com ');
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ email: 'ana@example.com' });
    const [row] = await database.db.select().from(user).where(eq(user.email, 'ana@example.com'));
    expect(row!.role).toBe('parent');
    expect(await familyOf('ana@example.com')).toBeDefined();

    const signIn = await call('auth/sign-in/email', {
      email: 'ana@example.com',
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    // A parent is not an admin.
    expect((await call('admin/families', undefined, cookieOf(signIn))).status).toBe(403);

    const again = await redeem(made.url, 'mallory@example.com');
    expect(again.status).toBe(410);
    expect(await again.json()).toMatchObject({ error: 'invite_dead' });
    expect(await database.db.select().from(user).where(eq(user.email, 'mallory@example.com'))).toHaveLength(0); // prettier-ignore
  });

  it('two redemptions of one link at once: exactly one account', async () => {
    const made = await invite();
    const statuses = await Promise.all([
      redeem(made.url, 'race1@example.com'),
      redeem(made.url, 'race2@example.com'),
    ]).then((rs) => rs.map((r) => r.status).sort());
    expect(statuses).toEqual([201, 410]);
  });

  it('an expired or unknown invite is refused and creates nothing', async () => {
    const made = await invite();
    await database.db
      .update(invites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(invites.tokenHash, createHash('sha256').update(tokenOf(made.url)).digest('hex')));
    const expired = await redeem(made.url, 'late@example.com');
    expect(expired.status).toBe(410);
    expect((await redeem('x/invite/not-a-real-token', 'late@example.com')).status).toBe(410);
    expect(await database.db.select().from(user).where(eq(user.email, 'late@example.com'))).toHaveLength(0); // prettier-ignore
  });

  it('a second parent joins the family the invite names', async () => {
    await redeem((await invite()).url, 'bo@example.com');
    await redeem((await invite()).url, 'cy@example.com');
    const bo = (await familyOf('bo@example.com'))!;
    const cy = (await familyOf('cy@example.com'))!;
    expect(bo).not.toBe(cy);

    const second = await invite(bo);
    expect(second.familyId).toBe(bo);
    expect((await redeem(second.url, 'dee@example.com')).status).toBe(201);
    expect(await familyOf('dee@example.com')).toBe(bo);

    const list = (await (await call('admin/families', undefined, admin)).json()) as AdminFamily[];
    expect(list.find((f) => f.id === bo)!.members).toEqual(['bo@example.com', 'dee@example.com']);
    expect(list.find((f) => f.id === cy)!.members).toEqual(['cy@example.com']);
    // Only the families made by redemptions: no family was made for the second parent.
    expect(await database.db.select().from(families)).toHaveLength(list.length);
  });

  it('an invite for a family that does not exist is 404', async () => {
    const res = await call(
      'admin/invites',
      { familyId: '00000000-0000-4000-8000-00000000abcd' },
      admin,
    );
    expect(res.status).toBe(404);
  });

  it('an email that already has an account is refused and leaves the invite unused', async () => {
    const made = await invite();
    const res = await redeem(made.url, 'kim@example.com');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'email_taken' });
    const [kim] = await database.db.select().from(user).where(eq(user.email, 'kim@example.com'));
    expect(kim!.role).toBe('admin');
    expect((await redeem(made.url, 'eve@example.com')).status).toBe(201);
  });

  it('refuses a short password, extra keys and a bad email with 400', async () => {
    const made = await invite();
    const token = tokenOf(made.url);
    for (const body of [
      { token, email: 'fay@example.com', password: 'short' },
      { token, email: 'not-an-email', password: PASSWORD },
      { token, email: 'fay@example.com', password: PASSWORD, role: 'admin' },
    ])
      expect((await call('invites/redeem', body)).status).toBe(400);
    expect((await redeem(made.url, 'fay@example.com')).status).toBe(201);
  });

  it('deleting a family removes its members, invites and campaigns', async () => {
    const familyId = (await familyOf('bo@example.com'))!;
    await invite(familyId);
    await database.db.insert(campaigns).values({ familyId, title: 'Ours', themeId: 'fantasy' });
    await database.db.delete(families).where(eq(families.id, familyId));
    expect(await database.db.select().from(familyMembers).where(eq(familyMembers.familyId, familyId))).toHaveLength(0); // prettier-ignore
    expect(await database.db.select().from(invites).where(eq(invites.familyId, familyId))).toHaveLength(0); // prettier-ignore
    expect(await database.db.select().from(campaigns).where(eq(campaigns.familyId, familyId))).toHaveLength(0); // prettier-ignore
  });
});
