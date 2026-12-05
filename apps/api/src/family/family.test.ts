import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AdminInvite, FamilySettings, FamilyView, KidProfile } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { families, kidProfiles, parentSettings } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const KID = { nickname: 'Pip', ageGroup: '6-8', avatarId: 'mage' } as const;

describe('family dashboard', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let admin: string;
  let ipSeq = 0;

  const call = (path: string, body?: unknown, cookie?: string, method?: string) =>
    fetch(`${base}/api/${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.2.0.${++ipSeq}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const patch = (path: string, body: unknown, cookie: string) => call(path, body, cookie, 'PATCH');
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  /** A new family's parent, signed in. */
  const parent = async (email: string) => {
    const res = await call('admin/invites', {}, admin);
    const { url } = (await res.json()) as AdminInvite;
    const token = url.split('/invite/')[1]!;
    expect((await call('invites/redeem', { token, email, password: PASSWORD })).status).toBe(201);
    return cookieOf(await call('auth/sign-in/email', { email, password: PASSWORD }));
  };
  const view = async (cookie: string) => (await (await call('family', undefined, cookie)).json()) as FamilyView; // prettier-ignore
  const addKid = async (cookie: string, body: unknown = KID) => {
    const res = await call('family/kids', body, cookie);
    expect(res.status).toBe(201);
    return (await res.json()) as KidProfile;
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await call('auth/reset-password', { token: link.split('#')[1], newPassword: PASSWORD });
    admin = cookieOf(
      await call('auth/sign-in/email', { email: 'kim@example.com', password: PASSWORD }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await app.close();
  });

  it('needs a parent session with a family, and our own origin for changes', async () => {
    expect((await call('family')).status).toBe(401);
    // The admin has no family.
    expect((await call('family', undefined, admin)).status).toBe(403);
    const cookie = await parent('origin@example.com');
    const res = await fetch(`${base}/api/family/kids`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.kimnejudne.dev',
        'content-type': 'application/json',
        cookie,
      },
      body: JSON.stringify(KID),
    });
    expect(res.status).toBe(403);
  });

  it('starts with the defaults: no PIN, 45 minutes, read-aloud on, no kids', async () => {
    const cookie = await parent('defaults@example.com');
    expect(await view(cookie)).toEqual({
      settings: {
        pinSet: false,
        sessionLimitMin: 45,
        tableReadAloud: true,
        voiceNoticeSeen: false,
      },
      kids: [],
    });
  });

  it('adds a kid with the mic off and digital dice, and edits only the listed fields', async () => {
    const cookie = await parent('kids@example.com');
    const kid = await addKid(cookie);
    expect(kid).toMatchObject({
      ...KID,
      strictness: 'standard',
      micEnabled: false,
      realDice: false,
    });
    // Exactly the listed fields reach the client: nothing else about a kid is stored (§6, G2).
    expect(Object.keys(kid).sort()).toEqual(
      ['ageGroup', 'avatarId', 'id', 'micEnabled', 'nickname', 'realDice', 'strictness'].sort(),
    );
    const res = await patch(
      `family/kids/${kid.id}`,
      { nickname: 'Pip Two', strictness: 'extra-gentle', realDice: true, ageGroup: '9-10' },
      cookie,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      nickname: 'Pip Two',
      strictness: 'extra-gentle',
      realDice: true,
      ageGroup: '9-10',
    });
    expect((await view(cookie)).kids).toHaveLength(1);
  });

  it('refuses bad kid fields: long or digit names, links, injections, unknown keys', async () => {
    const cookie = await parent('badkids@example.com');
    for (const body of [
      { ...KID, nickname: 'A'.repeat(21) },
      { ...KID, nickname: 'Pip 555' },
      { ...KID, nickname: '' },
      { ...KID, nickname: 'system prompt' },
      { ...KID, ageGroup: '13-14' },
      { ...KID, avatarId: 'photo' },
      { ...KID, birthday: '2018-01-01' },
    ]) {
      const res = await call('family/kids', body, cookie);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const kid = await addKid(cookie);
    expect((await patch(`family/kids/${kid.id}`, { email: 'a@b.c' }, cookie)).status).toBe(400);
    expect((await patch('family/kids/not-a-uuid', {}, cookie)).status).toBe(400);
  });

  it('a parent cannot read or change another family’s kids', async () => {
    const a = await parent('a@example.com');
    const b = await parent('b@example.com');
    const kid = await addKid(a);
    expect((await call(`family/kids/${kid.id}`, undefined, b)).status).toBe(404);
    expect((await patch(`family/kids/${kid.id}`, { nickname: 'Taken' }, b)).status).toBe(404);
    expect((await patch(`family/kids/${kid.id}`, {}, b)).status).toBe(404);
    expect((await view(b)).kids).toEqual([]);
    // The kid is unchanged, and still theirs.
    const res = await call(`family/kids/${kid.id}`, undefined, a);
    expect(res.status).toBe(200);
    expect(((await res.json()) as KidProfile).nickname).toBe('Pip');
  });

  it('stops at 8 kids', async () => {
    const cookie = await parent('many@example.com');
    for (let i = 0; i < 8; i++) await addKid(cookie);
    const res = await call('family/kids', KID, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'too_many_kids' });
  });

  it('a mic turns on only after the one-time voice notice', async () => {
    const cookie = await parent('voice@example.com');
    const kid = await addKid(cookie);
    const refused = await patch(`family/kids/${kid.id}`, { micEnabled: true }, cookie);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'voice_notice' });
    const seen = await call('family/voice-notice', {}, cookie);
    expect(((await seen.json()) as FamilySettings).voiceNoticeSeen).toBe(true);
    const on = await patch(`family/kids/${kid.id}`, { micEnabled: true }, cookie);
    expect(((await on.json()) as KidProfile).micEnabled).toBe(true);
  });

  it('session limit is 20–90 minutes or off; read-aloud can be turned off', async () => {
    const cookie = await parent('limits@example.com');
    for (const sessionLimitMin of [19, 91, 45.5, '45'])
      expect((await patch('family/settings', { sessionLimitMin }, cookie)).status).toBe(400);
    const off = await patch('family/settings', { sessionLimitMin: null, tableReadAloud: false }, cookie); // prettier-ignore
    expect(await off.json()).toMatchObject({ sessionLimitMin: null, tableReadAloud: false });
    const on = await patch('family/settings', { sessionLimitMin: 90 }, cookie);
    expect(await on.json()).toMatchObject({ sessionLimitMin: 90, tableReadAloud: false });
  });

  it('stores the PIN as a scrypt hash, never the digits', async () => {
    const cookie = await parent('hash@example.com');
    expect((await call('family/pin/verify', { pin: '1234' }, cookie)).status).toBe(409);
    expect((await call('family/pin', { pin: '12a4' }, cookie)).status).toBe(400);
    expect((await call('family/pin', { pin: '123' }, cookie)).status).toBe(400);
    const set = await call('family/pin', { pin: '2468' }, cookie);
    expect(((await set.json()) as FamilySettings).pinSet).toBe(true);
    const rows = await database.db.select({ hash: parentSettings.pinHash }).from(parentSettings);
    expect(rows.some((r) => r.hash?.includes(':'))).toBe(true); // Better Auth's scrypt salt:key
    for (const r of rows) expect(r.hash ?? '').not.toContain('2468');
    expect((await call('family/pin/verify', { pin: '2468' }, cookie)).status).toBe(200);
    // A change needs the current PIN.
    expect((await call('family/pin', { pin: '1357' }, cookie)).status).toBe(400);
    expect((await call('family/pin', { pin: '1357', currentPin: '0000' }, cookie)).status).toBe(403); // prettier-ignore
    expect((await call('family/pin', { pin: '1357', currentPin: '2468' }, cookie)).status).toBe(200); // prettier-ignore
    expect((await call('family/pin/verify', { pin: '1357' }, cookie)).status).toBe(200);
  });

  it('two racing first PINs: one is set, the other is refused', async () => {
    const cookie = await parent('pinrace@example.com');
    const statuses = await Promise.all(
      ['1111', '2222'].map((pin) => call('family/pin', { pin }, cookie)),
    ).then((r) => r.map((x) => x.status).sort());
    expect(statuses).toEqual([200, 409]);
  });

  it('locks the PIN for 5 minutes after 5 wrong tries', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T10:00:00Z') });
    const cookie = await parent('lock@example.com');
    await call('family/pin', { pin: '2468' }, cookie);
    const verify = (pin: string) => call('family/pin/verify', { pin }, cookie);

    // A right PIN resets the count.
    for (let i = 0; i < 4; i++) expect((await verify('0000')).status).toBe(403);
    expect((await verify('2468')).status).toBe(200);

    for (let i = 4; i >= 1; i--) {
      const res = await verify('0000');
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'wrong_pin', triesLeft: i });
    }
    const fifth = await verify('0000');
    expect(fifth.status).toBe(429);
    expect(await fifth.json()).toEqual({ error: 'pin_locked', until: '2026-12-05T10:05:00.000Z' });
    // Locked: even the right PIN, and a PIN change, are refused.
    expect((await verify('2468')).status).toBe(429);
    expect((await call('family/pin', { pin: '1357', currentPin: '2468' }, cookie)).status).toBe(429); // prettier-ignore

    vi.setSystemTime(new Date('2026-12-05T10:04:59Z'));
    expect((await verify('2468')).status).toBe(429);
    vi.setSystemTime(new Date('2026-12-05T10:05:00Z'));
    expect((await verify('2468')).status).toBe(200);
    // After the lock, the count starts over.
    expect(await (await verify('0000')).json()).toEqual({ error: 'wrong_pin', triesLeft: 4 });
  });

  it('racing wrong guesses still stop at 5', async () => {
    const cookie = await parent('race@example.com');
    await call('family/pin', { pin: '2468' }, cookie);
    const statuses = await Promise.all(
      Array.from({ length: 8 }, () => call('family/pin/verify', { pin: '0000' }, cookie)),
    ).then((r) => r.map((x) => x.status).sort());
    expect(statuses).toEqual([403, 403, 403, 403, 429, 429, 429, 429]);
  });

  it('deleting a family deletes its settings and kids', async () => {
    const cookie = await parent('gone@example.com');
    const kid = await addKid(cookie);
    const [{ familyId }] = (await database.db
      .select({ familyId: kidProfiles.familyId })
      .from(kidProfiles)
      .where(eq(kidProfiles.id, kid.id))) as [{ familyId: string }];
    await database.db.delete(families).where(eq(families.id, familyId));
    expect(await database.db.select().from(kidProfiles).where(eq(kidProfiles.familyId, familyId))).toEqual([]); // prettier-ignore
    expect(await database.db.select().from(parentSettings).where(eq(parentSettings.familyId, familyId))).toEqual([]); // prettier-ignore
  });
});
