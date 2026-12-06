import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  JOIN_CODE_ALPHABET,
  projectGame,
  type AdminInvite,
  type JoinView,
  type SeatInfo,
  type StartedPlaythrough,
  type TableStreamEvent,
  type TableView,
} from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { events, familyMembers, heroes, kidProfiles, playthroughs, seats, tables, user } from '../db/schema.js'; // prettier-ignore
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { FAMILY_FALLBACK, RETRACT_CHOICES } from '../guardrails/redirects.js';
import { appendTableEvents, PlayRepository } from '../play/play.repository.js';
import { seedTestOneShot } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { SEAT_COOKIE } from './tables.controller.js';

// A real (non-local) web origin, so the seat cookie's Domain and the stream's CORS are as in production.
const WEB = 'https://questpal.kimnejudne.dev';
const config: AuthConfig = { secret: 'test-better-auth-secret-at-least-32-chars', webOrigin: WEB };
const PASSWORD = 'correct horse battery';
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

// Log rows carry ids (a `dm_reply` row arrives as `reply`); `state`, `round` and `writing` are live.
type Frame = { id: number; data: Extract<TableStreamEvent, { type: 'tool_event' }> };

describe('tables, seats and device streams', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let admin: string;
  let ipSeq = 0;
  const streams: AbortController[] = [];

  const request = (
    path: string,
    init: {
      method?: string;
      body?: unknown;
      cookie?: string;
      ip?: string;
      headers?: Record<string, string>;
    } = {},
  ) =>
    // prettier-ignore
    fetch(`${base}/api/${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        origin: WEB,
        'x-forwarded-for': init.ip ?? `10.7.0.${++ipSeq % 250}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  const parent = async (email: string) => {
    const res = await request('admin/invites', { body: {}, cookie: admin });
    const { url } = (await res.json()) as AdminInvite;
    const token = url.split('/invite/')[1]!;
    await request('invites/redeem', { body: { token, email, password: PASSWORD } });
    const cookie = cookieOf(await request('auth/sign-in/email', { body: { email, password: PASSWORD } })); // prettier-ignore
    const [m] = await database.db
      .select({ familyId: familyMembers.familyId })
      .from(familyMembers)
      .innerJoin(user, eq(user.id, familyMembers.userId))
      .where(eq(user.email, email));
    return { cookie, familyId: m!.familyId };
  };
  /** A family playthrough started from the library: no heroes yet (F55). */
  const libraryStart = async (cookie: string) => {
    const lib = (await (await request('family/library', { cookie })).json()) as {
      campaigns: { id: string; title: string }[];
    };
    const id = lib.campaigns.find((c) => c.title === 'Test Trail')!.id;
    const res = await request(`family/library/${id}/start`, { method: 'POST', cookie });
    return ((await res.json()) as StartedPlaythrough).playthroughId;
  };
  /** A family playthrough with two kid heroes and a companion (as continuing play has). */
  const withHeroes = async (familyId: string) => {
    const play = app.get(PlayRepository);
    return play.create({
      campaignVersionId: await seedTestOneShot(database.db),
      ageGroup: '6-8',
      familyId,
      heroes: [
        { name: 'Wren', archetype: 'protector' },
        { name: 'Robin', archetype: 'trickster', isCompanion: true },
        { name: 'Ash', archetype: 'sharpshooter' },
      ],
    });
  };
  const openTable = async (cookie: string, playthroughId: string) => {
    const res = await request('family/tables', { body: { playthroughId }, cookie });
    expect(res.status).toBe(201);
    return (await res.json()) as TableView;
  };
  const join = (body: { code: string; token?: string; seatNo: number }, ip?: string) =>
    request('join', { body, ip });

  /** Opens an SSE stream and collects its frames as they arrive. */
  const listen = async (path: string, cookie: string, lastEventId?: number) => {
    const abort = new AbortController();
    streams.push(abort);
    const res = await fetch(`${base}/api/${path}`, {
      headers: { cookie, origin: WEB, ...(lastEventId ? { 'last-event-id': String(lastEventId) } : {}) }, // prettier-ignore
      signal: abort.signal,
    });
    const frames: Frame[] = [];
    /** Every message in order, with or without an id. */
    const all: TableStreamEvent[] = [];
    let ended = false;
    if (res.status === 200) {
      void (async () => {
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += value;
            const parts = buf.split('\n\n');
            buf = parts.pop()!;
            for (const p of parts) {
              const id = /^id: (\d+)$/m.exec(p)?.[1];
              const data = /^data: (.*)$/m.exec(p)?.[1];
              if (id && data) frames.push({ id: Number(id), data: JSON.parse(data) });
              if (data) all.push(JSON.parse(data));
            }
          }
        } catch {
          // aborted
        }
        ended = true;
      })();
    }
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(check()).toBe(true);
    };
    return {
      res,
      frames,
      all,
      until,
      types: () => frames.map((f) => f.data.event.type),
      waitFor: (n: number) => until(() => frames.length >= n),
      waitEnded: () => until(() => ended),
      close: () => abort.abort(),
    };
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await request('auth/reset-password', { body: { token: link.split('#')[1], newPassword: PASSWORD } }); // prettier-ignore
    admin = cookieOf(await request('auth/sign-in/email', { body: { email: 'kim@example.com', password: PASSWORD } })); // prettier-ignore
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const s of streams.splice(0)) s.abort();
  });

  afterAll(async () => {
    await app.close();
  });

  it('opens a table with a 4-letter code and a 128-bit join token, keeping only its hash', async () => {
    const me = await parent('open@example.com');
    const other = await parent('open-other@example.com');
    const id = await libraryStart(me.cookie);

    expect((await request('family/tables', { body: { playthroughId: id } })).status).toBe(401);
    const res404 = await request('family/tables', { body: { playthroughId: id }, cookie: other.cookie }); // prettier-ignore
    expect(res404.status).toBe(404);

    const t = await openTable(me.cookie, id);
    expect(t.code).toMatch(new RegExp(`^[${JOIN_CODE_ALPHABET}]{4}$`));
    expect(t.code).not.toMatch(/[ILO01]/);
    expect(Buffer.from(t.joinToken, 'base64url')).toHaveLength(16);
    expect(t).toMatchObject({ title: 'Test Trail', status: 'lobby', sessionNo: 1 });
    expect(t.seats).toEqual([1, 2, 3, 4].map((n) => ({ seatNo: n, heroId: null, name: null, archetype: null, taken: false }))); // prettier-ignore
    const [row] = await database.db.select().from(tables).where(eq(tables.id, t.id));
    expect(row!.joinTokenHash).toBe(sha256(t.joinToken));
    expect(JSON.stringify(row)).not.toContain(t.joinToken);

    // Opening again keeps the session and its code, with a new QR token (the old one stops working).
    const again = await openTable(me.cookie, id);
    expect(again).toMatchObject({ id: t.id, code: t.code, sessionNo: 1 });
    expect(again.joinToken).not.toBe(t.joinToken);
  });

  it('joins only an empty seat, gives a hashed 128-bit seat token in a cookie scoped to the web host', async () => {
    const me = await parent('join@example.com');
    const t = await openTable(me.cookie, await libraryStart(me.cookie));

    const preview = await request('join/preview', { body: { code: t.code.toLowerCase() } });
    expect(preview.status).toBe(200);
    expect((await preview.json()) as JoinView).toMatchObject({ title: 'Test Trail', lobbyOpen: true }); // prettier-ignore

    const res = await join({ code: t.code, seatNo: 3 });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ tableId: t.id, seatNo: 3, heroId: null });
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('qp_seat='))!;
    expect(cookie).toMatch(/Domain=questpal\.kimnejudne\.dev/i);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/Path=\/api/i);
    const token = /^qp_seat=([^;]+)/.exec(cookie)![1]!;
    expect(Buffer.from(token, 'base64url')).toHaveLength(16);
    const [seat] = await database.db.select().from(seats).where(eq(seats.tableId, t.id));
    expect(seat!.tokenHash).toBe(sha256(token));

    expect((await join({ code: t.code, seatNo: 3 })).status).toBe(409);
    expect((await join({ code: t.code, seatNo: 5 })).status).toBe(400);
    expect((await join({ code: 'ABCI', seatNo: 1 })).status).toBe(400); // I is not in the alphabet
    const reopened = await openTable(me.cookie, t.playthroughId);
    expect(reopened.seats.find((s) => s.seatNo === 3)!.taken).toBe(true);
  });

  it('closes the typed code after 30 minutes, while the QR token still joins an empty seat', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-06T10:00:00Z') });
    const me = await parent('lobby@example.com');
    const t = await openTable(me.cookie, await libraryStart(me.cookie));

    vi.setSystemTime(new Date('2026-12-06T10:29:59Z'));
    expect((await join({ code: t.code, seatNo: 1 })).status).toBe(201);
    vi.setSystemTime(new Date('2026-12-06T10:30:00Z'));
    expect((await join({ code: t.code, seatNo: 2 })).status).toBe(404);
    expect((await request('join/preview', { body: { code: t.code } })).status).toBe(404);
    const wrongToken = 'A'.repeat(22);
    expect((await join({ code: t.code, token: wrongToken, seatNo: 2 })).status).toBe(404);
    expect((await join({ code: t.code, token: t.joinToken, seatNo: 2 })).status).toBe(201);
    expect((await join({ code: t.code, token: t.joinToken, seatNo: 1 })).status).toBe(409); // still empty seats only
  });

  it('limits join attempts to 10 per IP per hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-07T10:00:00Z') });
    const me = await parent('limit@example.com');
    const t = await openTable(me.cookie, await libraryStart(me.cookie));
    const wrong = t.code === 'ZZZZ' ? 'YYYY' : 'ZZZZ';
    const ip = '10.9.9.9';

    // A good preview is free; wrong codes and every join count.
    expect((await request('join/preview', { body: { code: t.code }, ip })).status).toBe(200);
    for (let i = 0; i < 9; i++)
      expect((await join({ code: wrong, seatNo: 1 }, ip)).status).toBe(404);
    expect((await request('join/preview', { body: { code: wrong }, ip })).status).toBe(404);
    expect((await join({ code: t.code, seatNo: 1 }, ip)).status).toBe(429);
    expect((await request('join/preview', { body: { code: t.code }, ip })).status).toBe(429);
    expect((await join({ code: t.code, seatNo: 1 }, '10.9.9.10')).status).toBe(201); // another IP
    vi.setSystemTime(new Date('2026-12-07T11:00:01Z')); // the lobby is closed by now: the QR joins
    expect((await join({ code: t.code, token: t.joinToken, seatNo: 2 }, ip)).status).toBe(201);
  });

  it('never sends a seat another hero’s private events', async () => {
    const me = await parent('private@example.com');
    const id = await withHeroes(me.familyId);
    const t = await openTable(me.cookie, id);
    expect(t.seats.map((s) => [s.seatNo, s.name, s.archetype, s.taken])).toEqual([[1, 'Wren', 'protector', false], [2, 'Ash', 'sharpshooter', false]]); // prettier-ignore
    const [wren, ash] = t.seats.map((s) => s.heroId!);
    const seatCookie = async (seatNo: number) => cookieOf(await join({ code: t.code, seatNo }));
    const wrenSeat = await seatCookie(1);
    const ashSeat = await seatCookie(2);

    const wrenStream = await listen('seat/stream', wrenSeat);
    const ashStream = await listen('seat/stream', ashSeat);
    const tv = await listen(`family/tables/${t.id}/stream`, me.cookie);
    expect(wrenStream.res.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(wrenStream.res.headers.get('x-accel-buffering')).toBe('no');

    // A public change through the engine, then each hero's secrets.
    const play = app.get(PlayRepository);
    await play.apply(id, { type: 'change_gold', heroId: wren!, delta: 3, reason: 'found' }, () => 1, { tableId: t.id }); // prettier-ignore
    await database.db.transaction((tx) =>
      appendTableEvents(tx, id, t.id, [
        { type: 'move_ready', visibility: `hero:${wren}`, payload: { heroId: wren, moveId: 'secret-wren' } }, // prettier-ignore
        { type: 'level_up_chosen', visibility: `hero:${ash}`, payload: { heroId: ash, choice: 'secret-ash' } }, // prettier-ignore
      ]),
    );
    app.get(TableHub).notify(t.id);
    // A last public row after the secrets: once it arrives, everything before it has too (id order).
    await play.apply(id, { type: 'change_gold', heroId: ash!, delta: 1, reason: 'found' }, () => 1, { tableId: t.id }); // prettier-ignore
    await wrenStream.waitFor(5);
    await ashStream.waitFor(5);
    await tv.waitFor(4);
    expect(wrenStream.types()).toEqual([
      'seat_joined',
      'seat_joined',
      'gold_changed',
      'move_ready',
      'gold_changed',
    ]);
    expect(ashStream.types()).toEqual(['seat_joined', 'seat_joined', 'gold_changed', 'level_up_chosen', 'gold_changed']); // prettier-ignore
    expect(tv.types()).toEqual(['seat_joined', 'seat_joined', 'gold_changed', 'gold_changed']);
    expect(JSON.stringify(wrenStream.frames)).not.toContain('secret-ash');
    expect(JSON.stringify(ashStream.frames)).not.toContain('secret-wren');
    expect(JSON.stringify(tv.frames)).not.toMatch(/secret|"command"|dice/);
    expect(tv.frames[0]!.data.event).toEqual({ type: 'seat_joined', seatNo: 1, heroId: wren, name: 'Wren' }); // prettier-ignore
  });

  it('replays from Last-Event-ID without a gap, then continues live', async () => {
    const me = await parent('replay@example.com');
    const id = await withHeroes(me.familyId);
    const t = await openTable(me.cookie, id);
    const wren = t.seats[0]!.heroId!;
    const play = app.get(PlayRepository);
    const gold = () => play.apply(id, { type: 'change_gold', heroId: wren, delta: 1, reason: 'found' }, () => 1, { tableId: t.id }); // prettier-ignore
    for (let i = 0; i < 6; i++) await gold();
    // Another playthrough's rows interleave in the global id sequence; they never reach this table.
    const elsewhere = await withHeroes(me.familyId);
    const other = await openTable(me.cookie, elsewhere);
    await join({ code: other.code, seatNo: 1 });

    const first = await listen(`family/tables/${t.id}/stream`, me.cookie);
    await first.waitFor(6);
    const ids = first.frames.map((f) => f.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    first.close();

    // Reconnect from the third: exactly the 4th onwards, then rows appended after the reconnect.
    const again = await listen(`family/tables/${t.id}/stream`, me.cookie, ids[2]);
    await again.waitFor(3);
    expect(again.frames.map((f) => f.id)).toEqual(ids.slice(3));
    await gold();
    await join({ code: t.code, seatNo: 1 });
    await again.waitFor(5);
    const all = await database.db
      .select({ id: events.id, visibility: events.visibility })
      .from(events)
      .where(eq(events.tableId, t.id))
      .orderBy(events.id);
    const visible = all.filter((r) => r.visibility === 'public').map((r) => r.id);
    expect([...ids.slice(0, 3), ...again.frames.map((f) => f.id)]).toEqual(visible);
  });

  it('answers every seat POST without a valid seat token 401 no_seat, before reading the body', async () => {
    const routes = ['action', 'roll', 'device', 'level-up', 'hero', 'start'];
    for (const route of routes) {
      for (const cookie of [undefined, `${SEAT_COOKIE}=not-a-seat`]) {
        const res = await request(`seat/${route}`, { body: { bogus: 1 }, cookie });
        expect([route, res.status]).toEqual([route, 401]);
        expect(await res.json()).toEqual({ error: 'no_seat' });
      }
    }
  });

  it('tells a seat its table and seats, and the mic only when its kid’s parent turned it on', async () => {
    const me = await parent('seat-info@example.com');
    expect((await request('seat')).status).toBe(401);

    const lobby = await openTable(me.cookie, await libraryStart(me.cookie));
    const empty = cookieOf(await join({ code: lobby.code, seatNo: 2 }));
    const info = (await (await request('seat', { cookie: empty })).json()) as SeatInfo;
    expect(info).toMatchObject({ tableId: lobby.id, seatNo: 2, heroId: null, title: 'Test Trail', status: 'lobby', started: false, mic: false }); // prettier-ignore
    expect(info.themeId).toBeTruthy();
    expect(info.seats.filter((s) => s.taken).map((s) => s.seatNo)).toEqual([2]);

    const id = await withHeroes(me.familyId);
    const t = await openTable(me.cookie, id);
    const [wren, ash] = t.seats.map((s) => s.heroId!);
    const [kid] = await database.db
      .insert(kidProfiles)
      .values({
        familyId: me.familyId,
        nickname: 'Pip',
        ageGroup: '6-8',
        avatarId: 'star',
        micEnabled: true,
      }) // prettier-ignore
      .returning();
    await database.db.update(heroes).set({ kidProfileId: kid!.id }).where(eq(heroes.id, wren!));
    const wrenSeat = cookieOf(await join({ code: t.code, seatNo: 1 }));
    const ashSeat = cookieOf(await join({ code: t.code, seatNo: 2 }));
    expect(await (await request('seat', { cookie: wrenSeat })).json()).toMatchObject({ heroId: wren, mic: true, started: true }); // prettier-ignore
    expect(await (await request('seat', { cookie: ashSeat })).json()).toMatchObject({ heroId: ash, mic: false }); // prettier-ignore

    await database.db.update(kidProfiles).set({ micEnabled: false }).where(eq(kidProfiles.id, kid!.id)); // prettier-ignore
    expect(await (await request('seat', { cookie: wrenSeat })).json()).toMatchObject({ mic: false }); // prettier-ignore
    await request(`family/tables/${t.id}/seats/1`, { method: 'DELETE', cookie: me.cookie });
    expect((await request('seat', { cookie: wrenSeat })).status).toBe(401);
  });

  it('makes a hero and starts play over HTTP: the seat cookie, strict bodies, same origin (F64)', async () => {
    const me = await parent('heroes@example.com');
    const t = await openTable(me.cookie, await libraryStart(me.cookie));
    const seat = cookieOf(await join({ code: t.code, seatNo: 2 }));
    expect((await request('seat/hero', { cookie: '' })).status).toBe(401);
    expect((await request('seat/hero', { body: { kidProfileId: null, archetype: 'brain' }, cookie: '' })).status).toBe(401); // prettier-ignore
    const options = await (await request('seat/hero', { cookie: seat })).json();
    expect(options).toMatchObject({ skin: 'fantasy', kids: [] });
    expect((await request('seat/hero', { body: { kidProfileId: null, archetype: 'brain', name: 'x'.repeat(21) }, cookie: seat })).status).toBe(400); // prettier-ignore
    expect((await request('seat/hero', { body: { kidProfileId: null, archetype: 'brain', heroId: 'x' }, cookie: seat })).status).toBe(400); // prettier-ignore
    expect((await request('seat/hero', { body: { kidProfileId: null, archetype: 'brain' }, cookie: seat, headers: { origin: 'https://evil.example' } })).status).toBe(403); // prettier-ignore
    expect((await request('seat/hero', { body: { kidProfileId: null, archetype: 'brain', look: 'see www.example.com' }, cookie: seat })).status).toBe(422); // prettier-ignore
    expect((await request('seat/hero', { body: { kidProfileId: null, archetype: 'brain', name: 'Zed' }, cookie: seat })).status).toBe(204); // prettier-ignore
    expect(await (await request('seat', { cookie: seat })).json()).toMatchObject({ seatNo: 2, started: false }); // prettier-ignore
    expect((await request('seat/start', { body: { companion: 'yes' }, cookie: seat })).status).toBe(400); // prettier-ignore
    expect((await request('seat/start', { body: { companion: true }, cookie: seat })).status).toBe(204); // prettier-ignore
    const info = (await (await request('seat', { cookie: seat })).json()) as SeatInfo;
    expect(info).toMatchObject({ started: true, heroId: expect.any(String) });
    expect(info.seats.map((s) => [s.seatNo, s.name, s.taken])).toEqual([[2, 'Zed', true]]);
    expect((await request('seat/start', { body: { companion: false }, cookie: seat })).status).toBe(409); // prettier-ignore
  });

  it('lets a parent remove a seat: its token stops working and its stream closes', async () => {
    const me = await parent('remove@example.com');
    const other = await parent('remove-other@example.com');
    const t = await openTable(me.cookie, await libraryStart(me.cookie));
    const seat = cookieOf(await join({ code: t.code, seatNo: 2 }));
    const stream = await listen('seat/stream', seat);
    await stream.waitFor(1);

    expect((await request(`family/tables/${t.id}/seats/2`, { method: 'DELETE', cookie: other.cookie })).status).toBe(404); // prettier-ignore
    expect((await request(`family/tables/${t.id}/seats/2`, { method: 'DELETE', cookie: me.cookie })).status).toBe(204); // prettier-ignore
    await stream.waitEnded();
    expect((await listen('seat/stream', seat)).res.status).toBe(401);
    // The seat is empty again.
    expect((await join({ code: t.code, seatNo: 2 })).status).toBe(201);
  });

  it('resumes a paused table only for its own family, and with the PIN once one is set (F67)', async () => {
    const me = await parent('resume@example.com');
    const other = await parent('resume-other@example.com');
    const t = await openTable(me.cookie, await libraryStart(me.cookie));
    const resume = (cookie: string, body: object = {}) => request(`family/tables/${t.id}/resume`, { body, cookie }); // prettier-ignore
    const pausedAt = async () => (await database.db.select({ p: tables.pausedAt }).from(tables).where(eq(tables.id, t.id)))[0]!.p; // prettier-ignore
    const pause = () => database.db.update(tables).set({ pausedAt: new Date() }).where(eq(tables.id, t.id)); // prettier-ignore

    await pause();
    expect((await resume(other.cookie)).status).toBe(404);
    expect((await resume(me.cookie, { pin: '12a4' })).status).toBe(400);
    // No PIN set: nothing to ask.
    expect((await resume(me.cookie)).status).toBe(204);
    expect(await pausedAt()).toBeNull();

    expect((await request('family/pin', { body: { pin: '2468' }, cookie: me.cookie })).status).toBe(200); // prettier-ignore
    await pause();
    const noPin = await resume(me.cookie);
    expect([noPin.status, ((await noPin.json()) as { error: string }).error]).toEqual([403, 'pin_required']); // prettier-ignore
    const wrong = await resume(me.cookie, { pin: '1111' });
    expect([wrong.status, ((await wrong.json()) as { error: string }).error]).toEqual([403, 'wrong_pin']); // prettier-ignore
    expect(await pausedAt()).not.toBeNull();
    expect((await resume(me.cookie, { pin: '2468' })).status).toBe(204);
    expect(await pausedAt()).toBeNull();
  });

  it('expires every seat token when the session ends, and the next open starts session 2', async () => {
    const me = await parent('end@example.com');
    const id = await libraryStart(me.cookie);
    const t = await openTable(me.cookie, id);
    const seat = cookieOf(await join({ code: t.code, seatNo: 1 }));
    const seatStream = await listen('seat/stream', seat);
    const tv = await listen(`family/tables/${t.id}/stream`, me.cookie);
    await tv.waitFor(1);

    expect((await request(`family/tables/${t.id}/end`, { method: 'POST', cookie: me.cookie })).status).toBe(204); // prettier-ignore
    await tv.waitEnded();
    await seatStream.waitEnded();
    expect(tv.types()).toEqual(['seat_joined', 'table_ended']);
    expect((await listen('seat/stream', seat)).res.status).toBe(401);
    // A reconnect after the end is told to stop (204), not to retry.
    expect((await listen(`family/tables/${t.id}/stream`, me.cookie, tv.frames.at(-1)!.id)).res.status).toBe(204); // prettier-ignore
    expect((await join({ code: t.code, seatNo: 2 })).status).toBe(404);

    const next = await openTable(me.cookie, id);
    expect(next.sessionNo).toBe(2);
    expect(next.id).not.toBe(t.id);
  });

  it('ends a session left open for 12 hours when the table opens again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T10:00:00Z') });
    const me = await parent('stale@example.com');
    const id = await libraryStart(me.cookie);
    const t = await openTable(me.cookie, id);
    const seat = cookieOf(await join({ code: t.code, seatNo: 1 }, '10.8.0.1'));
    vi.setSystemTime(new Date('2026-12-08T22:00:00Z'));
    expect((await listen('seat/stream', seat)).res.status).toBe(401);
    expect((await join({ code: t.code, token: t.joinToken, seatNo: 2 }, '10.8.0.1')).status).toBe(404); // prettier-ignore
    const next = await openTable(me.cookie, id);
    expect(next.sessionNo).toBe(2);
    const [old] = await database.db.select().from(tables).where(eq(tables.id, t.id));
    expect(old!.status).toBe('ended');
  });

  it('answers CORS for WEB_ORIGIN on the two stream routes only', async () => {
    const preflight = (path: string, origin: string) =>
      fetch(`${base}/api/${path}`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'last-event-id' }, // prettier-ignore
      });
    const ok = await preflight('seat/stream', WEB);
    expect(ok.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(ok.headers.get('access-control-allow-credentials')).toBe('true');
    expect(ok.headers.get('access-control-allow-headers')).toMatch(/last-event-id/i);
    const tableStream = await preflight('family/tables/00000000-0000-4000-8000-000000000000/stream', WEB); // prettier-ignore
    expect(tableStream.headers.get('access-control-allow-origin')).toBe(WEB);
    expect((await preflight('seat/stream', 'https://evil.example')).headers.get('access-control-allow-origin')).not.toBe('https://evil.example'); // prettier-ignore
    expect((await preflight('family/library', WEB)).headers.get('access-control-allow-origin')).toBeNull(); // prettier-ignore
    const get = await request('seat/stream');
    expect(get.status).toBe(401);
    expect(get.headers.get('access-control-allow-origin')).toBe(WEB);
  });

  it('rounds: seats send drafts and Ready; streams carry only projected state and checked replies', async () => {
    const flags = app.get(FlagsService);
    await flags.set('family_enabled', true);
    try {
      const me = await parent('rounds@example.com');
      const id = await withHeroes(me.familyId);
      const t = await openTable(me.cookie, id);
      const [wren, ash] = t.seats.map((s) => s.heroId!);
      const wrenSeat = cookieOf(await join({ code: t.code, seatNo: 1 }));
      const ashSeat = cookieOf(await join({ code: t.code, seatNo: 2 })); // every hero seated: the DM opens
      const tv = await listen(`family/tables/${t.id}/stream`, me.cookie);
      const seat = await listen('seat/stream', wrenSeat);
      const replies = (s: typeof tv) => s.all.filter((m) => m.type === 'reply');
      const roundOpen = (s: typeof tv) => s.all.at(-1)?.type === 'round';
      await tv.until(() => replies(tv).length === 1 && roundOpen(tv));
      await seat.until(() => replies(seat).length === 1 && roundOpen(seat));

      // The body is parsed, the seat comes from the cookie, and other sites can't post for a kid.
      const act = (cookie: string, body: unknown, headers?: Record<string, string>) =>
        request('seat/action', { body, cookie, headers });
      expect((await act('', { text: 'hi', ready: false })).status).toBe(401);
      expect((await act(wrenSeat, { text: '  ', ready: true })).status).toBe(400);
      expect((await act(wrenSeat, { text: 'hi', ready: false, heroId: ash })).status).toBe(400);
      expect((await act(wrenSeat, { text: 'hi', ready: false }, { origin: 'https://evil.example' })).status).toBe(403); // prettier-ignore
      // F63's device actions: the same cookie, body and origin checks.
      expect((await request('seat/roll', { body: {}, cookie: '' })).status).toBe(401);
      expect((await request('seat/roll', { body: { d20: 21 }, cookie: wrenSeat })).status).toBe(
        400,
      );
      expect((await request('seat/device', { body: { action: 'fly' }, cookie: wrenSeat })).status).toBe(400); // prettier-ignore
      expect((await request('seat/device', { body: { action: 'potion', heroId: ash }, cookie: wrenSeat })).status).toBe(400); // prettier-ignore
      expect((await request('seat/device', { body: { action: 'potion' }, cookie: wrenSeat, headers: { origin: 'https://evil.example' } })).status).toBe(403); // prettier-ignore
      expect((await request('seat/roll', { body: {}, cookie: wrenSeat })).status).toBe(409); // no check asked
      // F65's level-up: the same checks, and 409 with no choice owed.
      const up = { choice: { kind: 'stat', stat: 'quick' } };
      expect((await request('seat/level-up', { body: up, cookie: '' })).status).toBe(401);
      expect((await request('seat/level-up', { body: { choice: { kind: 'stat', stat: 'luck' } }, cookie: wrenSeat })).status).toBe(400); // prettier-ignore
      expect((await request('seat/level-up', { body: { ...up, heroId: ash }, cookie: wrenSeat })).status).toBe(400); // prettier-ignore
      expect((await request('seat/level-up', { body: up, cookie: wrenSeat, headers: { origin: 'https://evil.example' } })).status).toBe(403); // prettier-ignore
      const owed = await request('seat/level-up', { body: up, cookie: wrenSeat });
      expect([owed.status, ((await owed.json()) as { error?: string }).error]).toEqual([409, 'no_level_up']); // prettier-ignore

      expect((await act(wrenSeat, { text: 'I talk to the troll fake:dm=family-fallback', ready: true })).status).toBe(204); // prettier-ignore
      await tv.until(() => {
        const r = tv.all.findLast((m) => m.type === 'round');
        return r?.type === 'round' && r.heroes[wren!] === 'ready' && r.heroes[ash!] === 'thinking';
      });
      expect((await act(ashSeat, { text: 'I wave', ready: true })).status).toBe(204);
      await tv.until(() => replies(tv).length === 2 && roundOpen(tv));
      await seat.until(() => replies(seat).length === 2);

      // The failed reply never reached a device: only our fallback line, after a `writing`.
      for (const s of [tv, seat]) {
        const text = JSON.stringify(s.all);
        expect(text).not.toContain('FAKE-UNSAFE');
        expect(text).not.toContain('fake:output-check');
        expect(text).not.toContain('I talk to the troll'); // drafts are never streamed
        const types = s.all.map((m) => m.type);
        expect(types.lastIndexOf('writing')).toBeLessThan(types.lastIndexOf('reply'));
      }
      expect(replies(seat).at(-1)).toEqual({ type: 'reply', text: FAMILY_FALLBACK, choices: RETRACT_CHOICES }); // prettier-ignore
      // Every `state` is the player projection of the game: exactly what projectGame gives.
      const { state } = await app.get(PlayRepository).load(id);
      const states = tv.all.filter((m) => m.type === 'state');
      expect(states.length).toBeGreaterThan(0);
      expect(states.at(-1)).toEqual({ type: 'state', state: JSON.parse(JSON.stringify(projectGame(state))) }); // prettier-ignore
      for (const m of [...states, ...seat.all.filter((x) => x.type === 'state')]) {
        expect(JSON.stringify(m)).not.toMatch(/dmOnly|"secret"/);
        expect(Object.keys((m as { state: object }).state).sort()).toEqual(Object.keys(projectGame(state)).sort()); // prettier-ignore
      }
      const [row] = await database.db.select().from(tables).where(eq(tables.id, t.id));
      expect(row!.status).toBe('playing');
    } finally {
      await flags.set('family_enabled', false);
    }
  });

  it('deletes tables, seats and their events with the playthrough', async () => {
    const me = await parent('cascade@example.com');
    const id = await libraryStart(me.cookie);
    const t = await openTable(me.cookie, id);
    await join({ code: t.code, seatNo: 1 });
    await database.db.delete(playthroughs).where(eq(playthroughs.id, id));
    expect(await database.db.select().from(tables).where(eq(tables.id, t.id))).toEqual([]);
    expect(await database.db.select().from(seats).where(eq(seats.tableId, t.id))).toEqual([]);
    expect(await database.db.select().from(events).where(eq(events.tableId, t.id))).toEqual([]);
  });
});
