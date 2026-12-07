import type { PGlite } from '@electric-sql/pglite';
import { MODELS } from '@questpal/shared';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import * as schema from '../db/schema.js';
import { flags, guestSessions, safetyFlags, spendLedger, user } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FLAG_CACHE_MS, FlagsService } from '../flags/flags.service.js';
import { SpendService } from '../spend/spend.service.js';
import { AdminService } from './admin.module.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';

describe('admin overview', () => {
  let database: Database;
  const clock = new Date('2027-03-10T12:00:00Z');
  const hoursAgo = (h: number) => new Date(clock.getTime() - h * 3_600_000);

  beforeAll(async () => {
    database = await testDatabase();
  });
  afterAll(() => database.close());

  it('spend per category against each cap, demo stats for the UTC day, and the switches', async () => {
    const db = database.db;
    const row = (category: 'demo' | 'family', amountUsd: number, createdAt: Date, status = 'settled') => ({ category, amountUsd, createdAt, status: status as 'settled', model: MODELS.sonnet, purpose: 'dm' as const }); // prettier-ignore
    await db.insert(spendLedger).values([
      row('demo', 0.5, hoursAgo(1)), // today
      row('demo', 0.25, hoursAgo(1), 'reserved'), // reserved counts, as the caps count it
      row('demo', 9, hoursAgo(1), 'released'), // released never counts
      row('demo', 1, hoursAgo(13)), // yesterday (UTC), this month
      row('demo', 2, new Date('2027-02-20T00:00:00Z')), // last month
      row('family', 3, hoursAgo(1)),
    ]);
    const [today1, , , yesterday] = await db
      .insert(guestSessions)
      .values([
        { oneShotId: 'x', ageGroup: '9-10', createdAt: hoursAgo(1), lastActiveAt: hoursAgo(1), status: 'ended' }, // prettier-ignore
        { oneShotId: 'x', ageGroup: '9-10', createdAt: hoursAgo(2), lastActiveAt: hoursAgo(1), status: 'ended', strikes: 3 }, // prettier-ignore
        { oneShotId: 'x', ageGroup: '9-10', createdAt: hoursAgo(2), lastActiveAt: hoursAgo(1) },
        { oneShotId: 'x', ageGroup: '9-10', createdAt: hoursAgo(14), lastActiveAt: hoursAgo(13), status: 'ended' }, // prettier-ignore
      ])
      .returning();
    await db.insert(safetyFlags).values([
      { guestSessionId: today1!.id, kind: 'input', verdict: 'unsafe', createdAt: hoursAgo(1) },
      { guestSessionId: today1!.id, kind: 'output', verdict: 'fail', createdAt: hoursAgo(1) },
      { guestSessionId: yesterday!.id, kind: 'input', verdict: 'unsafe', createdAt: hoursAgo(13) },
    ]);
    await db.update(flags).set({ value: true }).where(eq(flags.key, 'family_enabled'));

    const now = () => clock;
    const alerts = new AlertService({}, db, now);
    const service = new AdminService(
      db,
      now,
      new SpendService(db, now, alerts),
      new FlagsService(db, now, alerts),
    );
    const o = await service.overview();

    expect(o.spend).toEqual([
      {
        category: 'demo',
        caps: [
          { period: 'lifetime', spentUsd: 3.75, capUsd: 45 },
          { period: 'monthly', spentUsd: 1.75, capUsd: 7.5 },
          { period: 'daily', spentUsd: 0.75, capUsd: 1.5 },
        ],
      },
      { category: 'family', caps: [{ period: 'lifetime', spentUsd: 3, capUsd: 25 }] },
      { category: 'testing', caps: [{ period: 'lifetime', spentUsd: 0, capUsd: 19 }] },
      { category: 'reserve', caps: [{ period: 'lifetime', spentUsd: 0, capUsd: 3 }] },
    ]);
    // 3 started today; 1 finished today (the 3-strike end isn't a completion); 2 flags today.
    expect(o.demoToday).toEqual({ sessions: 3, completions: 1, flags: 2 });
    expect(o.flags).toEqual({
      demo_enabled: false,
      family_enabled: true,
      generation_enabled: false,
    });
  });

  // B17: postgres-js throws ERR_INVALID_ARG_TYPE on a Date bound in a raw sql template; PGlite
  // accepts it, so check what the overview's queries bind instead of whether they run here.
  it('binds no Date as a query parameter', async () => {
    const params: unknown[] = [];
    const client = (database.db as unknown as { $client: PGlite }).$client; // the test db is PGlite
    const db = drizzle(client, {
      schema,
      logger: { logQuery: (_query, p) => void params.push(...p) },
    });
    const now = () => clock;
    const alerts = new AlertService({}, db, now);
    const service = new AdminService(db, now, new SpendService(db, now, alerts), new FlagsService(db, now, alerts)); // prettier-ignore
    const o = await service.overview();
    expect(o.cache.map((c) => c.window)).toEqual(['1h', '24h']);
    expect(params.length).toBeGreaterThan(0);
    expect(params.filter((p) => p instanceof Date)).toEqual([]);
  });
});

describe('admin kill switches over HTTP', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let cookie: string;

  const call = (path: string, body?: unknown, headers: Record<string, string> = { cookie }) =>
    fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.webOrigin,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    const set = await call(
      'auth/reset-password',
      { token: link.split('#')[1], newPassword: PASSWORD },
      {},
    );
    expect(set.status).toBe(200);
    const res = await call(
      'auth/sign-in/email',
      { email: 'kim@example.com', password: PASSWORD },
      {},
    );
    cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  });
  afterAll(() => app.close());

  it('the overview and the switches are 401 without a session and 403 for a parent', async () => {
    expect((await call('admin/overview', undefined, {})).status).toBe(401);
    expect((await call('admin/flags', { key: 'demo_enabled', value: true }, {})).status).toBe(401);
    await database.db.update(user).set({ role: 'parent' });
    try {
      expect((await call('admin/overview')).status).toBe(403);
      expect((await call('admin/flags', { key: 'demo_enabled', value: true })).status).toBe(403);
    } finally {
      await database.db.update(user).set({ role: 'admin' });
    }
    expect(await app.get(FlagsService).isEnabled('demo_enabled')).toBe(false);
  });

  it('toggling demo_enabled pauses and resumes the demo at once, and alerts', async () => {
    const alerts = app.get(AlertService);
    alerts.sent.length = 0;
    expect((await call('demo/one-shots', undefined, {})).status).toBe(503);

    const on = await call('admin/flags', { key: 'demo_enabled', value: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ key: 'demo_enabled', value: true });
    expect((await call('demo/one-shots', undefined, {})).status).toBe(200);

    const off = await call('admin/flags', { key: 'demo_enabled', value: false });
    expect(await off.json()).toEqual({ key: 'demo_enabled', value: false });
    const paused = await call('demo/one-shots', undefined, {});
    expect(paused.status).toBe(503);
    expect(await paused.json()).toEqual({ paused: true });

    const overview = await call('admin/overview');
    expect(overview.status).toBe(200);
    expect(overview.headers.get('cache-control')).toBe('private, no-store');
    expect(((await overview.json()) as { flags: unknown }).flags).toEqual({
      demo_enabled: false,
      family_enabled: false,
      generation_enabled: false,
    });
    expect(alerts.sent.map((a) => a.title)).toEqual([
      'QuestPal kill switch: demo_enabled on',
      'QuestPal kill switch: demo_enabled off',
    ]);
  });

  it('another API instance sees the switch within 5 s', async () => {
    let clock = new Date('2027-03-10T12:00:00Z');
    const other = new FlagsService(
      database.db,
      () => clock,
      new AlertService({}, database.db, () => clock),
    );
    expect(await other.isEnabled('demo_enabled')).toBe(false);
    await call('admin/flags', { key: 'demo_enabled', value: true });
    clock = new Date(clock.getTime() + FLAG_CACHE_MS);
    expect(await other.isEnabled('demo_enabled')).toBe(true);
    await call('admin/flags', { key: 'demo_enabled', value: false });
  });

  it('the replay export: the finished sessions list, 400 for a malformed id, 404 for an unknown one', async () => {
    const list = await call('admin/demo-sessions');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('private, no-store');
    expect(await list.json()).toEqual([]);
    expect((await call('admin/demo-sessions/not-a-uuid')).status).toBe(400);
    const missing = await call('admin/demo-sessions/00000000-0000-4000-8000-000000000000');
    expect(missing.status).toBe(404);
  });

  it('the guard also covers other spellings of the path', async () => {
    expect((await call('ADMIN/overview', undefined, {})).status).toBe(401);
    expect((await call('Admin/flags/', { key: 'demo_enabled', value: true }, {})).status).toBe(401);
  });

  it('a switch posted from another origin is refused, even with the session cookie', async () => {
    const res = await call(
      'admin/flags',
      { key: 'demo_enabled', value: true },
      { cookie, origin: 'https://other.kimnejudne.dev' },
    );
    expect(res.status).toBe(403);
    expect(await app.get(FlagsService).isEnabled('demo_enabled')).toBe(false);
  });

  it('refuses an unknown switch or a non-boolean value', async () => {
    expect((await call('admin/flags', { key: 'everything', value: false })).status).toBe(400);
    expect((await call('admin/flags', { key: 'demo_enabled', value: 'off' })).status).toBe(400);
    expect((await call('admin/flags', { key: 'demo_enabled', value: true, x: 1 })).status).toBe(
      400,
    );
  });
});
