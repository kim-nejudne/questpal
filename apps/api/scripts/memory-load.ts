// Memory measurement for the API container's limit (F81, spec §13 Hosting): runs the built API
// (`apps/api/dist/main.js`, fake LLM) under 8 concurrent demo sessions played to their end plus a
// family table with 4 devices (the TV stream and 3 seats making heroes and playing rounds), while a
// preloaded sampler records the process's memory. Prints the idle and peak numbers.
//
//   pnpm --filter "@questpal/api..." build && pnpm --filter @questpal/api memory:load [--rounds N] [--heap MB]
//
// No Docker, no network: the database is PGlite in this process behind pglite-socket, so the API
// runs its production driver (postgres.js), its production demo limits (each visitor its own
// X-Forwarded-For address; a 429 turn waits and retries) and the fake LLM, and the sampled process
// is the API alone. `--heap` runs it under --max-old-space-size, as the container does.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../src/db/schema.js';
import { FLAG_CACHE_MS } from '../src/flags/flags.service.js';
import { seedTestOneShot } from '../src/play/seed.js';

const { values: args } = parseArgs({
  options: { rounds: { type: 'string', default: '10' }, heap: { type: 'string' } },
});
const ROUNDS = Number(args.rounds);
const DEMO_SESSIONS = 8;
const PORT = 3997;
const DB_PORT = 3996;
const inviteToken = randomBytes(32).toString('base64url');
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const dir = mkdtempSync(join(tmpdir(), 'questpal-memory-'));
const samples = join(dir, 'samples.json');

type Mem = Record<'rss' | 'heapUsed' | 'heapTotal' | 'external' | 'arrayBuffers', number>;
type Report = { now: Mem; peak: Mem };
// Every 100 ms: the current numbers and each one's peak.
const SAMPLER = `
import { writeFileSync } from 'node:fs';
const peak = {}; let now;
const tick = () => {
  now = process.memoryUsage();
  for (const [k, v] of Object.entries(now)) peak[k] = Math.max(peak[k] ?? 0, v);
  writeFileSync(${JSON.stringify(samples)}, JSON.stringify({ now, peak }));
};
setInterval(tick, 100).unref();
process.on('exit', tick);`;

const mb = (n: number) => `${Math.round(n / 2 ** 20)} MB`;
const read = (): Report => JSON.parse(readFileSync(samples, 'utf8')) as Report;
const show = (label: string, r: Report, m: Mem = r.now) =>
  console.log(
    `${label.padEnd(6)} rss ${mb(m.rss)} · heapUsed ${mb(m.heapUsed)} · heapTotal ${mb(m.heapTotal)} · external ${mb(m.external)} · arrayBuffers ${mb(m.arrayBuffers)}`,
  );

/** A client with its own cookie jar and address (each device and visitor is one). */
function client(ip: string) {
  const jar = new Map<string, string>();
  return async (
    path: string,
    init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
  ) => {
    const res = await fetch(BASE + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        origin: ORIGIN,
        // `trust proxy` 2 (Vercel, then nginx): the client is the second address from the right.
        'x-forwarded-for': `${ip}, 127.0.0.1`,
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal ?? AbortSignal.timeout(90_000),
    }).catch((err: Error) => {
      throw new Error(`${path}: ${err.message}`);
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv!.indexOf('=');
      jar.set(kv!.slice(0, i), kv!.slice(i + 1));
    }
    return res;
  };
}
type Client = ReturnType<typeof client>;

const dataOf = (text: string) =>
  text.split('\n\n').flatMap((f) => /^data: (.*)$/m.exec(f)?.[1] ?? []).map((d) => JSON.parse(d) as { type: string; ended?: true }); // prettier-ignore

async function ok(res: Response, what: string) {
  if (!res.ok) throw new Error(`${what}: ${res.status} ${await res.text()}`);
  return res;
}

/** One visitor plays a demo session to its end (as scripts/playtest/demo-end.ts does). */
async function demo(n: number): Promise<number> {
  const api = client(`10.0.1.${n + 1}`);
  await ok(await api('/api/demo/sessions', { body: { oneShotId: 'test-oneshot', archetype: 'sharpshooter', ageGroup: '9-10', name: 'Wren', turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' } }), `demo ${n} start`); // prettier-ignore
  for (let i = 0; i < 30; i++) {
    const res = await api('/api/turns', { body: i === 0 ? {} : { choice: 0 } });
    if (res.status === 409) return i;
    if (res.status === 429) {
      await res.text();
      await new Promise((r) => setTimeout(r, 2000));
      i--;
      continue;
    }
    const events = dataOf(await (await ok(res, `demo ${n} turn ${i}`)).text());
    if (events.at(-1)?.ended) return i + 1;
  }
  throw new Error(`demo ${n} never ended`);
}

/** Reads an SSE stream in the background, counting events by type, until aborted. */
function listen(api: Client, path: string, abort: AbortController) {
  const seen: Record<string, number> = {};
  const done = (async () => {
    const res = await ok(await api(path, { signal: abort.signal }), path);
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body!) {
        buf += decoder.decode(chunk as Uint8Array, { stream: true });
        const cut = buf.lastIndexOf('\n\n');
        if (cut < 0) continue;
        for (const e of dataOf(buf.slice(0, cut + 2))) seen[e.type] = (seen[e.type] ?? 0) + 1;
        buf = buf.slice(cut + 2);
      }
    } catch (err) {
      if (!abort.signal.aborted) throw err;
    }
  })();
  return { seen, done };
}

async function until(check: () => boolean, ms: number, what: string) {
  for (const end = Date.now() + ms; !check(); await new Promise((r) => setTimeout(r, 50)))
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
}

/** A parent opens a table on the TV; 3 phones join, make heroes and play `ROUNDS` rounds. */
async function table(inviteToken: string): Promise<number> {
  const parent = client('10.0.2.1');
  const login = { email: 'load@example.com', password: 'load-test-password' };
  await ok(await parent('/api/invites/redeem', { body: { token: inviteToken, ...login } }), 'redeem'); // prettier-ignore
  await ok(await parent('/api/auth/sign-in/email', { body: login }), 'sign in');
  const library = (await (await ok(await parent('/api/family/library'), 'library')).json()) as { campaigns: { id: string }[] }; // prettier-ignore
  const { playthroughId } = (await (await ok(await parent(`/api/family/library/${library.campaigns[0]!.id}/start`, { method: 'POST' }), 'start')).json()) as { playthroughId: string }; // prettier-ignore
  const t = (await (await ok(await parent('/api/family/tables', { body: { playthroughId } }), 'open table')).json()) as { id: string; code: string; joinToken: string }; // prettier-ignore

  const abort = new AbortController();
  const tv = listen(parent, `/api/family/tables/${t.id}/stream`, abort);
  const archetypes = ['protector', 'sharpshooter', 'brain'] as const;
  const seats = archetypes.map(() => client('10.0.2.2')); // one home network
  for (const [i, seat] of seats.entries()) {
    await ok(await seat('/api/join', { body: { code: t.code, token: t.joinToken, seatNo: i + 1 } }), `join ${i + 1}`); // prettier-ignore
    listen(seat, '/api/seat/stream', abort);
    await ok(await seat('/api/seat/hero', { body: { kidProfileId: null, archetype: archetypes[i] } }), `hero ${i + 1}`); // prettier-ignore
  }
  await ok(await seats[0]!('/api/seat/start', { body: { companion: false } }), 'seat start');

  // Each DM turn is one `reply` on the TV: the opening scene, then one per round. Every 2 s until
  // the next one, every seat answers Ready and rolls (409s are fine: not its turn, no check pending,
  // or the DM is writing); a round that still waits resolves on its own after 60 s.
  const replies = () => tv.seen.reply ?? 0;
  await until(() => replies() >= 1, 30_000, 'the opening scene');
  for (let played = 0; played < ROUNDS; played++) {
    const target = replies() + 1;
    for (let tries = 0; replies() < target; tries++) {
      if (tries > 300) throw new Error(`round ${played + 1} never resolved`);
      if (tries % 8 === 0)
        for (const seat of seats) {
          await seat('/api/seat/action', { body: { text: 'I look around carefully', ready: true } }); // prettier-ignore
          await seat('/api/seat/roll', { body: {} });
        }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  // No `POST …/end`: it holds the playthrough's transaction while other work needs the database,
  // which one shared PGlite session can't serve (real Postgres can). The streams just close.
  abort.abort();
  await tv.done.catch(() => {});
  return tv.seen.reply ?? 0;
}

/**
 * pglite-socket serves every connection from one Postgres session and feeds it one protocol message
 * at a time, keeping a connection's turn only while a transaction is open. So another connection's
 * messages can land inside an extended-protocol cycle (Parse … Sync), and postgres.js with
 * `prepare: false` (Neon's pooler) describes an unnamed statement in one cycle and binds it in the
 * next ("prepared statement does not exist"). This handle reports "in a transaction" from a
 * cycle's first message to its Sync, and on through the next cycle after one that only described.
 */
function sticky(db: PGlite): PGlite {
  let open = false;
  let ran = false;
  let describing = false;
  const step = (type: string) => {
    if (type === 'S') {
      describing = open && !ran;
      open = ran = false;
    } else if ('PBDECH'.includes(type)) {
      open = true;
      ran ||= type === 'E';
    }
  };
  return new Proxy(db, {
    get(target, key) {
      if (key === 'isInTransaction') return () => open || describing || target.isInTransaction();
      if (key === 'execProtocolRawStream')
        return async (
          message: Uint8Array,
          opts: Parameters<PGlite['execProtocolRawStream']>[1],
        ) => {
          const result = await target.execProtocolRawStream(message, opts);
          step(String.fromCharCode(message[0]!));
          return result;
        };
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value; // prettier-ignore
    },
  });
}

// The database: PGlite in this process, served over the Postgres protocol, so the API runs its
// production driver (postgres.js) and its measured memory holds no database.
const pg = await PGlite.create({ extensions: { vector } });
const server = new PGLiteSocketServer({ db: sticky(pg), port: DB_PORT, host: '127.0.0.1', maxConnections: 32 }); // prettier-ignore
await server.start();
const dbUrl = `postgres://postgres@127.0.0.1:${DB_PORT}/postgres`;

const api = spawn(
  process.execPath,
  [
    `--import=data:text/javascript,${encodeURIComponent(SAMPLER)}`,
    ...(args.heap ? [`--max-old-space-size=${args.heap}`] : []),
    fileURLToPath(new URL('../dist/main.js', import.meta.url)),
  ],
  {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PORT: String(PORT),
      DATABASE_URL: dbUrl,
      DATABASE_URL_UNPOOLED: dbUrl,
      BETTER_AUTH_SECRET: 'memory-load-only-better-auth-secret',
      COOKIE_SECRET: 'memory-load-only-cookie-secret-not-real',
      WEB_ORIGIN: ORIGIN,
      // Explicit, so a changed default can never make this a paid run.
      LLM_MODE: 'fake',
      EMBEDDINGS_MODE: 'fake',
    },
  },
);
let exited = false;
api.on('exit', () => (exited = true));
try {
  for (let i = 0; ; i++) {
    if (exited) throw new Error('the API exited during start-up');
    if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) break; // prettier-ignore
    if (i > 600) throw new Error('the API never answered /api/health');
    await new Promise((r) => setTimeout(r, 100));
  }
  // Migrated by the API at start-up; now the one-shot, the switches and a new-family invite.
  const db = drizzle(pg, { schema });
  await seedTestOneShot(db);
  await db.update(schema.flags).set({ value: true }).where(inArray(schema.flags.key, ['demo_enabled', 'family_enabled'])); // prettier-ignore
  await db.insert(schema.invites).values({ tokenHash: createHash('sha256').update(inviteToken).digest('hex'), expiresAt: new Date(Date.now() + 86_400_000) }); // prettier-ignore
  await new Promise((r) => setTimeout(r, FLAG_CACHE_MS + 1000));
  show('idle', read());

  const started = Date.now();
  const [turns, replies] = await Promise.all([
    Promise.all(Array.from({ length: DEMO_SESSIONS }, (_, n) => demo(n))),
    table(inviteToken),
  ]);
  console.log(`load   ${DEMO_SESSIONS} demo sessions (${turns.join(', ')} turns) and a table (${replies} replies) in ${((Date.now() - started) / 1000).toFixed(1)} s`); // prettier-ignore
  if (exited) throw new Error('the API exited under load');
  const r = read();
  show('after', r);
  show('peak', r, r.peak);
} finally {
  api.kill('SIGTERM');
  await new Promise((r) => (exited ? r(null) : api.once('exit', r)));
  await server.stop();
  await pg.close();
  rmSync(dir, { recursive: true, force: true });
}
