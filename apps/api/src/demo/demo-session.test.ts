import { fixedRng } from '@questpal/rules';
import { StartDemoSession, type DemoOneShotCard, type DemoSessionView } from '@questpal/shared';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { guestSessions, playthroughs, spendLedger } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { zodDto, ZodBodyPipe } from '../http/zod-body.pipe.js';
import { PlayRepository } from '../play/play.repository.js';
import { TurnGate } from '../turns/turn-gate.js';
import { NO_DEMO_LIMITS } from './limits.js';
import { readGuestId, readPlays, signGuestId, signPlays } from './guest-cookie.js';

let database: Database;
let app: NestExpressApplication;
let base: string;

beforeAll(async () => {
  database = await testDatabase();
  // The F32 visitor limits have their own tests (limits.test.ts); here they'd trip on the many starts.
  app = await createApp(database, { logger: false, demo: { limits: NO_DEMO_LIMITS } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(() => app.close());
beforeEach(() => app.get(FlagsService).set('demo_enabled', true));

const body = {
  oneShotId: 'test-oneshot',
  archetype: 'protector',
  name: 'Pip',
  ageGroup: '9-10',
  turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX', // Cloudflare's test token; the test secret passes it
};

const post = (b: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/demo/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(b),
  });
const get = (cookie?: string) =>
  fetch(`${base}/api/demo/session`, { headers: cookie ? { cookie } : {} });

/** Starts a session; returns its `Cookie` header value, its id and the view. */
async function start(b: unknown = body, headers?: Record<string, string>) {
  const res = await post(b, headers);
  expect(res.status).toBe(201);
  const setCookie = res.headers.get('set-cookie')!;
  const cookie = setCookie.split(';')[0]!;
  const guestId = decodeURIComponent(cookie.split('=')[1]!).split('.')[0]!;
  return { setCookie, cookie, guestId, view: (await res.json()) as DemoSessionView };
}

const playthroughOf = async (guestId: string) =>
  (
    await database.db
      .select({ id: playthroughs.id })
      .from(playthroughs)
      .where(eq(playthroughs.guestSessionId, guestId))
  )[0]!.id;

describe('demo sessions', () => {
  it('flag off → 503 {paused: true} on start and restore, and nothing is created', async () => {
    await app.get(FlagsService).set('demo_enabled', false);
    const before = await database.db.select({ n: count() }).from(guestSessions);
    const res = await post(body);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ paused: true });
    expect((await get()).status).toBe(503);
    expect(await database.db.select({ n: count() }).from(guestSessions)).toEqual(before);
  });

  it('starts a guest session: signed httpOnly cookie, hero plus companion, projected state', async () => {
    const { setCookie, guestId, view } = await start(body, {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
    });
    expect(setCookie).toMatch(/^qp_guest=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\/api/);

    const hero = view.state.heroes.find((h) => h.id === view.heroId)!;
    const companion = view.state.heroes.find((h) => h.id === view.companionId)!;
    expect(view.state.heroes).toHaveLength(2);
    expect(hero).toMatchObject({ name: 'Pip', archetype: 'protector' });
    expect(companion).toMatchObject({ name: 'Wizard', archetype: 'brain' });
    expect(view.transcript).toEqual([]);
    expect(view.turnInFlight).toBe(false);
    expect(view.ageGroup).toBe('9-10'); // the 📖 button shows the picked reading level
    expect(view.state.checks).toEqual({});
    // The player projection: no DM-only text or monster HP numbers.
    expect(JSON.stringify(view)).not.toMatch(/dmOnly|"hp":\d+,"hpMax":\d+,"status"/);

    const [row] = await database.db
      .select()
      .from(guestSessions)
      .where(eq(guestSessions.id, guestId));
    expect(row).toMatchObject({
      oneShotId: 'test-oneshot',
      ageGroup: '9-10',
      deviceClass: 'mobile',
      status: 'active',
    });
    // F32: the IP is kept only as its salted hash (§9.6).
    expect(row!.ipHash).toMatch(/^[\w-]{43}$/);
  });

  it('without a new name the hero keeps its themed name', async () => {
    const { name: _, ...unnamed } = body;
    const { view } = await start({ ...unnamed, archetype: 'trickster' });
    expect(view.state.heroes.map((h) => [h.archetype, h.name])).toEqual([
      ['trickster', 'Rogue'],
      ['protector', 'Knight'],
    ]);
  });

  it('the cookie restores the transcript, sheet, pending roll and a turn in flight', async () => {
    const { cookie, guestId, view } = await start();
    const res = await get(cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(view);

    const play = app.get(PlayRepository);
    const id = await playthroughOf(guestId);
    await play.insertTurn({
      playthroughId: id,
      roundNo: 1,
      mode: 'party',
      actions: [{ heroId: view.heroId, text: 'I knock on the door' }],
      narration: 'The door creaks open.',
      choices: [{ text: 'Go in', icon: 'door' }],
    });
    const applied = await play.apply(
      id,
      {
        type: 'request_check',
        heroIds: [view.heroId],
        stat: 'strong',
        difficulty: 'normal',
        reason: 'push the stuck door',
      },
      fixedRng(),
    );
    expect('rejected' in applied).toBe(false);
    app.get(TurnGate).enter(id);

    const restored = (await (await get(cookie)).json()) as DemoSessionView;
    expect(restored.transcript).toEqual([
      {
        turnId: expect.any(String), // the stored turn's id, for the replay export (F38)
        round: 1,
        actions: [{ heroId: view.heroId, text: 'I knock on the door' }],
        narration: 'The door creaks open.',
        choices: [{ text: 'Go in', icon: 'door' }],
      },
    ]);
    expect(restored.state.checks[view.heroId]).toMatchObject({ stat: 'strong', rolled: false });
    expect(JSON.stringify(restored)).not.toContain('push the stuck door'); // the DM's reason
    expect(restored.turnInFlight).toBe(true);
    app.get(TurnGate).leave(id);
  });

  it("a second session's cookie can't read the first", async () => {
    const a = await start();
    const b = await start({ ...body, name: 'Bo' });
    const viewB = (await (await get(b.cookie)).json()) as DemoSessionView;
    expect(viewB.heroId).toBe(b.view.heroId);
    expect(viewB.heroId).not.toBe(a.view.heroId);
    expect(JSON.stringify(viewB)).not.toContain('Pip');

    // B's signature on A's id, an unsigned id, garbage, or no cookie: no session.
    const forged = `qp_guest=${a.guestId}.${b.cookie.split('.').at(-1)}`;
    for (const cookie of [forged, `qp_guest=${a.guestId}`, 'qp_guest=x.y', undefined]) {
      const res = await get(cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: 'no_session' });
    }
  });

  it('a session older than 24 hours is not restored, even with a valid cookie', async () => {
    const { cookie, guestId } = await start();
    await database.db
      .update(guestSessions)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(guestSessions.id, guestId));
    expect((await get(cookie)).status).toBe(404);
  });

  it('bodies are parsed by the shared schema: unknown keys and bad fields are 400', async () => {
    const before = await database.db.select({ n: count() }).from(guestSessions);
    for (const bad of [
      { ...body, extra: 1 },
      { ...body, name: 'A'.repeat(21) },
      { ...body, name: 'Call 555-1234' },
      { ...body, name: '<b>hi</b>' },
      { ...body, ageGroup: '13-14' },
      { ...body, archetype: 'dragon' },
      { archetype: 'protector', ageGroup: '9-10' },
      { ...body, turnstileToken: '' },
      { ...body, turnstileToken: undefined },
    ]) {
      const res = await post(bad);
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; fields: string[] };
      expect(json.error).toBe('invalid_body');
      expect(JSON.stringify(json)).not.toMatch(/555|<b>|dragon|AAAA/); // never echoes the input
    }
    expect(await database.db.select({ n: count() }).from(guestSessions)).toEqual(before);
  });

  it('a visitor starts 3 sessions a day; the 4th is 429 with the limit message, and nothing is created', async () => {
    const playsOf = (res: Response) =>
      res.headers.getSetCookie().find((c) => c.startsWith('qp_plays='));
    let plays = '';
    for (let i = 1; i <= 3; i++) {
      const res = await post(body, plays ? { cookie: plays } : {});
      expect(res.status).toBe(201);
      const set = playsOf(res)!;
      expect(set).toMatch(/HttpOnly/i);
      expect(set).toMatch(/Path=\/api/);
      plays = set.split(';')[0]!;
      expect(decodeURIComponent(plays)).toMatch(new RegExp(`_${i}\\.`));
    }
    const before = await database.db.select({ n: count() }).from(guestSessions);
    const fourth = await post(body, { cookie: plays });
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({
      error: 'daily_limit',
      message: "You've played 3 adventures today. Come back tomorrow!",
    });
    expect(await database.db.select({ n: count() }).from(guestSessions)).toEqual(before);

    // A count changed by hand fails its signature and starts from 0 (the unit test covers the day).
    const [value, mac] = decodeURIComponent(plays.slice('qp_plays='.length)).split('.');
    const forged = value!.replace(/_3$/, '_1');
    for (const cookie of [`qp_plays=${forged}.${mac}`, 'qp_plays=garbage'])
      expect((await post(body, { cookie })).status).toBe(201);
  });

  it('only demo one-shots can be started', async () => {
    const before = await database.db.select({ n: count() }).from(guestSessions);
    const res = await post({ ...body, oneShotId: 'dragonfall-keep' });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'unknown_one_shot' });
    expect(await database.db.select({ n: count() }).from(guestSessions)).toEqual(before);
  });
});

describe('theme pick', () => {
  const list = () => fetch(`${base}/api/demo/one-shots`);

  it('lists each demo one-shot with its skin and 4 heroes, public fields only', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    const cards = (await res.json()) as DemoOneShotCard[];
    expect(cards).toHaveLength(1);
    const [card] = cards;
    expect(card).toMatchObject({
      id: 'test-oneshot',
      title: 'Test Trail',
      hook: 'Walk from the village to the cave and find the lost cheese.',
      skin: 'fantasy',
    });
    expect(card!.heroes.map((h) => h.archetype)).toEqual([
      'protector',
      'sharpshooter',
      'trickster',
      'brain',
    ]);
    expect(card!.heroes[0]).toEqual({
      archetype: 'protector',
      name: 'Knight',
      description: 'Knight hero',
      stats: { strong: 3, quick: 1, clever: 0 },
      hp: 12,
      move: { name: 'Move 0', description: expect.any(String) },
    });
    const raw = JSON.stringify(cards);
    expect(raw).not.toMatch(/dmOnly|bigSecret|notes|startingGear|effect/);
  });

  it('paused (flag off) → 503 {paused: true}', async () => {
    await app.get(FlagsService).set('demo_enabled', false);
    const res = await list();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ paused: true });
  });

  it('a demo budget that cannot pay for one more call pauses the list and the start', async () => {
    const before = await database.db.select({ n: count() }).from(guestSessions);
    const [row] = await database.db
      .insert(spendLedger)
      .values({
        category: 'demo',
        amountUsd: 1.48, // the $1.50 daily cap minus less than one call
        status: 'settled',
        model: 'claude-sonnet-5-5',
        purpose: 'dm',
        createdAt: new Date(),
      })
      .returning({ id: spendLedger.reservationId });
    try {
      for (const res of [await list(), await post(body)]) {
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ paused: true });
      }
      expect(await database.db.select({ n: count() }).from(guestSessions)).toEqual(before);
    } finally {
      await database.db.delete(spendLedger).where(eq(spendLedger.reservationId, row!.id));
    }
    expect((await list()).status).toBe(200);
  });
});

describe('guest cookie and body pipe', () => {
  const secret = 'x'.repeat(32);
  const id = '3f1c6c2e-8a4b-4f0e-9d6a-1b2c3d4e5f60';

  it('reads back only what it signed with the same secret', () => {
    const signed = signGuestId(id, secret);
    expect(readGuestId(`a=1; qp_guest=${signed}; b=2`, secret)).toBe(id);
    expect(readGuestId(`qp_guest=${signed}`, 'y'.repeat(32))).toBeNull();
    expect(readGuestId(`qp_guest=${signed.slice(0, -1)}A`, secret)).toBeNull();
    expect(readGuestId(`qp_guest=${signGuestId('not-a-uuid', secret)}`, secret)).toBeNull();
    expect(readGuestId(undefined, secret)).toBeNull();
  });

  it('the plays count is today’s, signed: another day, secret or a guest cookie reads 0', () => {
    const plays = `qp_plays=${signPlays('2026-12-05', 2, secret)}`;
    expect(readPlays(`a=1; ${plays}`, secret, '2026-12-05')).toBe(2);
    expect(readPlays(plays, secret, '2026-12-06')).toBe(0);
    expect(readPlays(plays, 'y'.repeat(32), '2026-12-05')).toBe(0);
    expect(readPlays(`qp_plays=${signGuestId(id, secret)}`, secret, '2026-12-05')).toBe(0);
    expect(readPlays(undefined, secret, '2026-12-05')).toBe(0);
  });

  it('refuses a @Body() or @Query() without a schema and passes other params through', () => {
    const pipe = new ZodBodyPipe();
    expect(() => pipe.transform({}, { type: 'body', metatype: Object })).toThrow(/zodDto/);
    expect(() => pipe.transform({}, { type: 'query', metatype: Object })).toThrow(/zodDto/);
    expect(pipe.transform('x', { type: 'param' })).toBe('x');
    const Dto = zodDto(StartDemoSession);
    expect(pipe.transform({ ...body, name: ' Pip ' }, { type: 'body', metatype: Dto })).toEqual({
      ...body,
      name: 'Pip',
    });
  });
});
