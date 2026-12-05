// F32: Turnstile at session start and the visitor limits (spec §9.3, §9.6).
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  DAILY_LIMIT_MESSAGE,
  DEMO_BUSY_MESSAGE,
  SLOW_DOWN_MESSAGE,
  TURNSTILE_ACTION,
} from '@questpal/shared';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { guestSessions, ipSalts } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { DEMO_LIMITS, DemoLimits } from './limits.js';
import { SITEVERIFY, TEST_SECRET_PASS, TurnstileService } from './turnstile.js';

const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const body = { oneShotId: 'test-oneshot', archetype: 'protector', ageGroup: '9-10', turnstileToken: TOKEN }; // prettier-ignore

let database: Database;
const apps: NestExpressApplication[] = [];

/** An app on the shared database, with the spec's limits unless `demo` says otherwise. */
async function serve(options: Parameters<typeof createApp>[1] = {}) {
  const app = await createApp(database, { logger: false, ...options });
  await app.listen(0, '127.0.0.1');
  await app.get(FlagsService).set('demo_enabled', true);
  apps.push(app);
  return { app, base: await app.getUrl() };
}

const start = (base: string, headers: Record<string, string> = {}, b: unknown = body) =>
  fetch(`${base}/api/demo/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(b),
  });

/** Each test gets a fresh set of guest rows, so the limits count only its own starts. */
const clearSessions = () => database.db.execute(sql`truncate guest_sessions cascade`);

beforeAll(async () => {
  database = await testDatabase();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await clearSessions();
});
afterAll(async () => {
  for (const app of apps) await app.close();
});

describe('client IP (trust proxy = 2)', () => {
  it('via Vercel and nginx the client is two hops back; direct, the address nginx saw', async () => {
    const { app, base } = await serve();
    const limits = app.get(DemoLimits);
    // The socket peer (127.0.0.1) plays nginx. Vercel set the client, nginx appended Vercel.
    const proxied = await start(base, { 'x-forwarded-for': '203.0.113.7, 198.51.100.2' });
    // Straight to the API host: nginx appended the caller.
    const direct = await start(base, { 'x-forwarded-for': '203.0.113.9' });
    expect([proxied.status, direct.status]).toEqual([201, 201]);
    const hashes = (await database.db.select({ h: guestSessions.ipHash }).from(guestSessions)).map((r) => r.h); // prettier-ignore
    expect(hashes.sort()).toEqual(
      [await limits.ipHash('203.0.113.7'), await limits.ipHash('203.0.113.9')].sort(),
    );
  });

  it('raw IPs are never stored: no table holds the address, only its salted hash', async () => {
    const { base } = await serve();
    expect((await start(base, { 'x-forwarded-for': '203.0.113.42, 198.51.100.2' })).status).toBe(201); // prettier-ignore
    // PGlite's driver returns {rows}.
    const tables = await database.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const rows = (tables as unknown as { rows: { table_name: string }[] }).rows;
    expect(rows.length).toBeGreaterThan(5);
    for (const { table_name } of rows) {
      const dump = await database.db.execute(sql.raw(`select * from "${table_name}"`));
      expect(JSON.stringify(dump), table_name).not.toMatch(/203\.0\.113\.42|198\.51\.100\.2/);
    }
  });
});

describe('sessions', () => {
  it('3 sessions a day per IP hash: the 4th is 429 daily_limit even without the cookie', async () => {
    const { base } = await serve();
    const ip = { 'x-forwarded-for': '203.0.113.10, 198.51.100.2' };
    for (let i = 0; i < 3; i++) expect((await start(base, ip)).status).toBe(201);
    const fourth = await start(base, ip); // no qp_plays cookie: a cleared browser
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ error: 'daily_limit', message: DAILY_LIMIT_MESSAGE });
    expect((await database.db.select({ n: count() }).from(guestSessions))[0]!.n).toBe(3);
    // Another address is still welcome.
    expect((await start(base, { 'x-forwarded-for': '203.0.113.11, 198.51.100.2' })).status).toBe(201); // prettier-ignore
  });

  it('parallel starts from one IP are counted one by one', async () => {
    const { base } = await serve();
    const ip = { 'x-forwarded-for': '203.0.113.12, 198.51.100.2' };
    const codes = (await Promise.all([1, 2, 3, 4, 5].map(() => start(base, ip)))).map((r) => r.status); // prettier-ignore
    expect(codes.sort()).toEqual([201, 201, 201, 429, 429]);
  });

  it('≤8 playing at once: the 9th start is 429 busy until one ends', async () => {
    const { base } = await serve();
    const from = (i: number) => ({ 'x-forwarded-for': `203.0.113.${100 + i}, 198.51.100.2` });
    for (let i = 0; i < 8; i++) expect((await start(base, from(i))).status).toBe(201);
    const ninth = await start(base, from(8));
    expect(ninth.status).toBe(429);
    expect(await ninth.json()).toEqual({ error: 'busy', message: DEMO_BUSY_MESSAGE });
    const [one] = await database.db.select({ id: guestSessions.id }).from(guestSessions).limit(1);
    await database.db.update(guestSessions).set({ status: 'ended' }).where(eq(guestSessions.id, one!.id)); // prettier-ignore
    expect((await start(base, from(8))).status).toBe(201);
  });

  it('6 turns a minute per session: the 7th is 429 slow_down and runs nothing', async () => {
    const { base } = await serve();
    const res = await start(base, { 'x-forwarded-for': '203.0.113.13, 198.51.100.2' });
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const turn = (b: unknown) =>
      fetch(`${base}/api/turns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(b),
      });
    for (let i = 0; i < 6; i++) {
      const r = await turn(i ? { text: 'We look around' } : {});
      expect(r.status).toBe(200);
      await r.text();
    }
    const [before] = await database.db.select({ used: guestSessions.turnsUsed }).from(guestSessions); // prettier-ignore
    const seventh = await turn({ text: 'We look around' });
    expect(seventh.status).toBe(429);
    expect(await seventh.json()).toEqual({ error: 'slow_down', message: SLOW_DOWN_MESSAGE });
    expect(await database.db.select({ used: guestSessions.turnsUsed }).from(guestSessions)).toEqual([before]); // prettier-ignore
  });
});

describe('DemoLimits with a moving clock', () => {
  let now = new Date('2026-12-05T10:00:00Z');
  const limits = () => new DemoLimits(database.db, () => now, DEMO_LIMITS);

  it('turns: 6 a minute per session, 30 an hour per IP, each trips at its number', async () => {
    now = new Date('2026-12-05T10:00:00Z');
    const l = limits();
    for (let i = 0; i < 6; i++) l.takeTurn('session-a', 'ip-1');
    expect(() => l.takeTurn('session-a', 'ip-1')).toThrow(expect.objectContaining({ status: 429 }));
    now = new Date('2026-12-05T10:01:00.001Z');
    l.takeTurn('session-a', 'ip-1'); // a minute later: allowed again
    // 23 more from other sessions on the same IP make 30 this hour.
    for (let i = 0; i < 23; i++) l.takeTurn(`session-${i}`, 'ip-1');
    expect(() => l.takeTurn('session-new', 'ip-1')).toThrow(expect.objectContaining({ status: 429 })); // prettier-ignore
    l.takeTurn('session-new', 'ip-2'); // another IP isn't held back
    now = new Date('2026-12-05T11:00:00.001Z');
    l.takeTurn('session-new', 'ip-1'); // the first turns left the hour
  });

  it('a session not seen for 10 minutes no longer counts as playing', async () => {
    now = new Date('2026-12-05T10:00:00Z');
    const l = limits();
    for (let i = 0; i < 8; i++)
      await l.admit({ oneShotId: 'test-oneshot', ageGroup: '9-10', ipHash: `h${i}` });
    await expect(l.admit({ oneShotId: 'test-oneshot', ageGroup: '9-10', ipHash: 'h8' })).rejects.toMatchObject({ status: 429 }); // prettier-ignore
    now = new Date('2026-12-05T10:10:00.001Z');
    await l.admit({ oneShotId: 'test-oneshot', ageGroup: '9-10', ipHash: 'h8' });
  });

  it('the salt rotates each UTC day and only today’s row is kept', async () => {
    now = new Date('2026-12-05T23:59:00Z');
    const l = limits();
    const today = await l.ipHash('203.0.113.7');
    expect(await l.ipHash('203.0.113.7')).toBe(today);
    expect(await limits().ipHash('203.0.113.7')).toBe(today); // a second instance shares the salt
    now = new Date('2026-12-06T00:00:01Z');
    expect(await l.ipHash('203.0.113.7')).not.toBe(today);
    expect((await database.db.select({ day: ipSalts.day }).from(ipSalts)).map((r) => r.day)).toEqual(['2026-12-06']); // prettier-ignore
  });
});

describe('Turnstile', () => {
  it('a failing token is 403 and creates nothing; Cloudflare’s test secret is answered offline', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const fail = new TurnstileService('2x0000000000000000000000000000000AA');
    expect(await fail.verify(TOKEN)).toBe(false);
    expect(await new TurnstileService(TEST_SECRET_PASS).verify(TOKEN)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();

    const { base } = await serve({ demo: { turnstileSecret: '2x0000000000000000000000000000000AA' } }); // prettier-ignore
    const res = await start(base, { 'x-forwarded-for': '203.0.113.14, 198.51.100.2' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'turnstile_failed' });
    expect((await database.db.select({ n: count() }).from(guestSessions))[0]!.n).toBe(0);
  });

  it('a real secret asks siteverify (without the IP) and needs success for our action', async () => {
    const reply = vi.fn(async () => Response.json({ success: true, action: TURNSTILE_ACTION }));
    vi.stubGlobal('fetch', reply);
    const t = new TurnstileService('real-secret-from-the-droplet');
    expect(await t.verify(TOKEN)).toBe(true);
    const [url, init] = reply.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SITEVERIFY);
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      secret: 'real-secret-from-the-droplet',
      response: TOKEN,
    });
    reply.mockImplementation(async () => Response.json({ success: true, action: 'other' }));
    expect(await t.verify(TOKEN)).toBe(false);
    reply.mockImplementation(async () => Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] })); // prettier-ignore
    expect(await t.verify(TOKEN)).toBe(false);
    reply.mockImplementation(async () => new Response('', { status: 500 }));
    await expect(t.verify(TOKEN)).rejects.toThrow();
  });

  it('live mode without TURNSTILE_SECRET_KEY: the demo reports paused (not configured)', async () => {
    const { base } = await serve({ llm: { mode: 'live', keys: { demo: 'test-anthropic-key' } } });
    const res = await start(base);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ paused: true });
    expect((await fetch(`${base}/api/demo/one-shots`)).status).toBe(503);
  });
});
