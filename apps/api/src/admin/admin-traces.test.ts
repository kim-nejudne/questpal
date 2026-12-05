// F78: /admin's trace search, generation runs, invites list and revoke, cache hit rate, and the
// error-spike count of unexpected 5xx answers. Over HTTP with PGlite and a real admin session.
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  AdminInvite,
  AdminInviteRow,
  AdminOverview,
  AdminRunRow,
  AdminTrace,
} from '@questpal/shared';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { AuthConfig } from '../auth/auth.js';
import { InvitesService } from '../auth/invites.js';
import { createAdminLink } from '../auth/setup-link.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import {
  campaigns,
  campaignVersions,
  generationRuns,
  guestSessions,
  invites,
  llmCalls,
  playthroughs,
  spendLedger,
  turns,
  user,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { eq } from 'drizzle-orm';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const ONESHOT = JSON.parse(
  readFileSync(new URL('../../../../packages/shared/fixtures/test-oneshot.json', import.meta.url), 'utf8'), // prettier-ignore
) as Record<string, unknown>;
const SONNET = 'claude-sonnet-5-5' as const;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

describe('admin traces, runs, invites and monitoring', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let cookie: string;
  const ids: Record<string, string> = {};

  const call = (
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = { cookie },
  ) =>
    fetch(`${base}/api/${path}`, {
      method,
      headers: {
        origin: config.webOrigin,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const traces = async (query: string) => {
    const res = await call(`admin/traces?${query}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as AdminTrace[]).map((t) => t.id);
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await call('auth/reset-password', 'POST', { token: link.split('#')[1], newPassword: PASSWORD }, {}); // prettier-ignore
    const res = await call('auth/sign-in/email', 'POST', { email: 'kim@example.com', password: PASSWORD }, {}); // prettier-ignore
    cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const db = database.db;
    const [c] = await db.insert(campaigns).values({ slug: 'trace-test', title: 'Trail', themeId: 'fantasy', status: 'approved' }).returning(); // prettier-ignore
    const [v] = await db.insert(campaignVersions).values({ campaignId: c!.id, version: 1, json: ONESHOT, frozen: true }).returning(); // prettier-ignore
    const [g] = await db.insert(guestSessions).values({ oneShotId: 'x', ageGroup: '9-10' }).returning(); // prettier-ignore
    const [demoPt, familyPt] = await db
      .insert(playthroughs)
      .values([
        { campaignVersionId: v!.id, guestSessionId: g!.id, chapterId: 'c1', locationId: 'l1' },
        { campaignVersionId: v!.id, chapterId: 'c1', locationId: 'l1' },
      ])
      .returning();
    const turn = (playthroughId: string) => ({ playthroughId, roundNo: 1, mode: 'solo', actions: [] }); // prettier-ignore
    const [demoTurn, familyTurn] = await db
      .insert(turns)
      .values([turn(demoPt!.id), turn(familyPt!.id)])
      .returning();
    const rows = await db
      .insert(llmCalls)
      .values([
        // A demo DM call, 30 minutes ago: 300 of 1000 input tokens read from the cache.
        { turnId: demoTurn!.id, category: 'demo', purpose: 'dm', model: SONNET, inputTokens: 600, cacheWriteTokens: 100, cacheReadTokens: 300, toolCalls: [{ id: 't1', name: 'roll_check', input: { reason: 'Mira climbs' } }], rejections: [{ tool: 'give_item', code: 'unknown_item', detail: 'x' }], guardrailVerdicts: [{ stage: 'output', verdict: 'pass', category: null }], createdAt: minutesAgo(30) }, // prettier-ignore
        // A blocked demo input's classifier: no turn, linked by the ledger's session id.
        { category: 'demo', purpose: 'classifier', model: SONNET, inputTokens: 100, createdAt: minutesAgo(20) }, // prettier-ignore
        // A failed demo call, 5 hours ago: counts in the 24 h cache rate only.
        { turnId: demoTurn!.id, category: 'demo', purpose: 'dm', model: SONNET, inputTokens: 1000, error: 'api_529', createdAt: minutesAgo(300) }, // prettier-ignore
        { turnId: familyTurn!.id, category: 'family', purpose: 'dm', model: SONNET, cacheReadTokens: 400, toolCalls: [{ id: 't2', name: 'narrate', input: { text: 'Wren opens it' } }], error: 'timeout', createdAt: minutesAgo(10) }, // prettier-ignore
        // Two days old: outside both cache windows.
        { category: 'testing', purpose: 'judge', model: SONNET, inputTokens: 5000, createdAt: minutesAgo(2 * 24 * 60) }, // prettier-ignore
      ])
      .returning();
    await db.insert(spendLedger).values({ category: 'demo', amountUsd: 0.001, status: 'settled', model: SONNET, purpose: 'classifier', sessionId: g!.id, llmCallId: rows[1]!.id, createdAt: minutesAgo(20) }); // prettier-ignore
    Object.assign(ids, {
      guest: g!.id,
      demoTurn: demoTurn!.id,
      familyPt: familyPt!.id,
      familyTurn: rows[3]!.id,
      blocked: rows[1]!.id,
      failed: rows[2]!.id,
      dm: rows[0]!.id,
      judge: rows[4]!.id,
    });
    await db.insert(generationRuns).values([
      { category: 'reserve', inputs: {}, status: 'stored', costUsd: 0.5, steps: [{ step: 'outline', status: 'ok', inputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, costUsd: 0.5, latencyMs: 1 }], createdAt: minutesAgo(60), finishedAt: minutesAgo(55) }, // prettier-ignore
      { category: 'family', inputs: {}, status: 'failed', steps: [{ step: 'outline', status: 'failed', error: 'api_529', inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 1 }], createdAt: minutesAgo(5) }, // prettier-ignore
    ]);
  });
  afterAll(() => app.close());

  it('only admins: 401 without a session and 403 for a parent, on every new route', async () => {
    const routes: [string, string][] = [
      ['admin/traces', 'GET'],
      ['admin/generation-runs', 'GET'],
      ['admin/invites', 'GET'],
      ['admin/invites/00000000-0000-4000-8000-000000000000', 'DELETE'],
    ];
    for (const [path, method] of routes)
      expect((await call(path, method, undefined, {})).status).toBe(401);
    await database.db.update(user).set({ role: 'parent' });
    try {
      for (const [path, method] of routes) expect((await call(path, method)).status).toBe(403);
    } finally {
      await database.db.update(user).set({ role: 'admin' });
    }
  });

  it('trace search filters by turn, session, category and error, newest first', async () => {
    const all = await traces('');
    expect(all).toEqual([ids.familyTurn, ids.blocked, ids.dm, ids.failed, ids.judge]);
    expect(await traces(`turn=${ids.demoTurn}`)).toEqual([ids.dm, ids.failed]);
    // A guest session: its turns' calls and the classifier call only the ledger links.
    expect(await traces(`session=${ids.guest}`)).toEqual([ids.blocked, ids.dm, ids.failed]);
    expect(await traces(`session=${ids.familyPt}`)).toEqual([ids.familyTurn]);
    expect(await traces('category=family')).toEqual([ids.familyTurn]);
    expect(await traces('error=any')).toEqual([ids.familyTurn, ids.failed]);
    expect(await traces('error=api_529')).toEqual([ids.failed]);
    expect(await traces(`category=demo&error=any&session=${ids.guest}`)).toEqual([ids.failed]);
    expect(await traces(`session=${ids.familyPt}&category=demo`)).toEqual([]);
  });

  it('a trace carries numbers, codes and tool names, never tool arguments', async () => {
    const res = await call(`admin/traces?turn=${ids.demoTurn}&error=any`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const [failed] = (await res.json()) as AdminTrace[];
    expect(failed).toMatchObject({ id: ids.failed, category: 'demo', error: 'api_529' });
    const [dm] = (await (await call(`admin/traces?turn=${ids.demoTurn}`)).json()) as AdminTrace[];
    expect(dm).toMatchObject({
      tools: ['roll_check'],
      rejections: [{ tool: 'give_item', code: 'unknown_item' }],
      verdicts: [{ stage: 'output', verdict: 'pass' }],
      inputTokens: 600,
      cacheReadTokens: 300,
    });
    const text = JSON.stringify(await (await call('admin/traces')).json());
    expect(text).not.toContain('Mira');
    expect(text).not.toContain('Wren');
    expect(text).not.toContain('detail');
  });

  it('refuses a malformed filter, an unknown one and a repeated one', async () => {
    for (const q of [
      'turn=nope',
      'category=everything',
      'error=DROP%20TABLE',
      'who=me',
      'category=demo&category=family',
    ])
      // prettier-ignore
      expect((await call(`admin/traces?${q}`)).status, q).toBe(400);
  });

  it('generation runs: newest first, with cost, step count and the last error', async () => {
    const res = await call('admin/generation-runs');
    const runs = (await res.json()) as AdminRunRow[];
    expect(
      runs.map(({ id: _id, createdAt: _c, finishedAt, ...r }) => ({
        ...r,
        finished: !!finishedAt,
      })),
    ).toEqual([
      // prettier-ignore
      { category: 'family', status: 'failed', costUsd: 0, steps: 1, error: 'api_529', finished: false }, // prettier-ignore
      { category: 'reserve', status: 'stored', costUsd: 0.5, steps: 1, error: null, finished: true }, // prettier-ignore
    ]);
  });

  it('the overview has the live cache hit rate over the last hour and day', async () => {
    const o = (await (await call('admin/overview')).json()) as AdminOverview;
    // 1 h: the demo DM call (300 of 1000), the classifier (0 of 100), the family call (400 of 400).
    // 24 h adds the failed call (0 of 1000).
    expect(o.cache).toEqual([
      { window: '1h', calls: 3, rate: 700 / 1500 },
      { window: '24h', calls: 4, rate: 700 / 2500 },
    ]);
  });

  it('invites: listed newest first with their state; an unused one is revoked and its link dies', async () => {
    const made = async (familyId?: string) =>
      (await (await call('admin/invites', 'POST', familyId ? { familyId } : {})).json()) as AdminInvite; // prettier-ignore
    const first = await made();
    const res = await call('invites/redeem', 'POST', { token: first.url.split('/invite/')[1], email: 'pat@example.com', password: PASSWORD }, {}); // prettier-ignore
    expect(res.status).toBe(201);
    const [family] = (await (await call('admin/families')).json()) as { id: string }[];
    const second = await made(family!.id);

    const list = (await (await call('admin/invites')).json()) as AdminInviteRow[];
    expect(list.map(({ family: f, status, usedAt }) => ({ f, status, used: !!usedAt }))).toEqual([
      { f: { id: family!.id, members: ['pat@example.com'] }, status: 'pending', used: false },
      { f: null, status: 'used', used: true },
    ]);
    expect(JSON.stringify(list)).not.toContain(second.url.split('/invite/')[1]);

    expect((await call(`admin/invites/${list[1]!.id}`, 'DELETE')).status).toBe(409);
    expect((await call(`admin/invites/${list[0]!.id}`, 'DELETE', undefined, { cookie, origin: 'https://other.kimnejudne.dev' })).status).toBe(403); // prettier-ignore
    expect((await call(`admin/invites/${list[0]!.id}`, 'DELETE')).status).toBe(204);
    expect((await call(`admin/invites/${list[0]!.id}`, 'DELETE')).status).toBe(404);
    expect((await call('admin/invites/not-a-uuid', 'DELETE')).status).toBe(400);
    const dead = await call('invites/redeem', 'POST', { token: second.url.split('/invite/')[1], email: 'sam@example.com', password: PASSWORD }, {}); // prettier-ignore
    expect(dead.status).toBe(410);
    const after = (await (await call('admin/invites')).json()) as AdminInviteRow[];
    expect(after.map((i) => i.status)).toEqual(['used']);
  });

  it('an expired invite is listed as expired', async () => {
    await call('admin/invites', 'POST', {});
    const [newest] = (await (await call('admin/invites')).json()) as AdminInviteRow[];
    await database.db.update(invites).set({ expiresAt: minutesAgo(1) }).where(eq(invites.id, newest!.id)); // prettier-ignore
    const [again] = (await (await call('admin/invites')).json()) as AdminInviteRow[];
    expect(again!.status).toBe('expired');
  });

  it('five unexpected 5xx answers in 5 minutes send the error-spike alert; a paused 503 does not count', async () => {
    const alerts = app.get(AlertService);
    alerts.sent.length = 0;
    for (let i = 0; i < 6; i++) expect((await call('demo/one-shots', 'GET', undefined, {})).status).toBe(503); // prettier-ignore
    expect(alerts.sent).toEqual([]);
    const spy = vi.spyOn(app.get(InvitesService), 'redeem').mockRejectedValue(new Error('boom'));
    try {
      for (let i = 0; i < 5; i++) {
        const res = await call('invites/redeem', 'POST', { token: 'x', email: 'a@example.com', password: PASSWORD }, {}); // prettier-ignore
        expect(res.status).toBe(500);
      }
    } finally {
      spy.mockRestore();
    }
    // `finish` fires after the client has its answer; let the event loop catch up.
    await new Promise((r) => setImmediate(r));
    expect(alerts.sent).toEqual([
      { title: 'QuestPal error spike', body: '5 API errors in 5 minutes: http 500 x5' },
    ]);
  });
});
