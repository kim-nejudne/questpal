import { createServer } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from './database.js';
import { flags } from './schema.js';
import { openPglite } from './pglite.js';
import { testDatabase } from './test-db.js';

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// PGlite's driver returns {rows}; postgres.js returns the rows themselves.
async function query(database: Database, statement: ReturnType<typeof sql>): Promise<unknown> {
  const result: unknown = await database.db.execute(statement);
  return Array.isArray(result) ? [...result] : (result as { rows: unknown[] }).rows;
}
const advisoryLocks = (database: Database) =>
  query(database, sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`);

describe('migrations on PGlite', () => {
  let database: Database;
  beforeAll(async () => {
    database = await testDatabase();
  });
  afterAll(() => database.close());

  it('seed every kill switch off', async () => {
    const rows = await database.db.select().from(flags).orderBy(flags.key);
    expect(rows).toEqual([
      { key: 'demo_enabled', value: false },
      { key: 'family_enabled', value: false },
      { key: 'generation_enabled', value: false },
    ]);
  });

  it('turn on only the PGLITE_FLAGS_ON switches (dev and CI), refusing unknown names', async () => {
    const dev = await openPglite('memory', ['demo_enabled']);
    try {
      const rows = await dev.db.select().from(flags).orderBy(flags.key);
      expect(rows.map((r) => [r.key, r.value])).toEqual([
        ['demo_enabled', true],
        ['family_enabled', false],
        ['generation_enabled', false],
      ]);
    } finally {
      await dev.close();
    }
    await expect(openPglite('memory', ['demo_enabld'])).rejects.toThrow(
      /unknown flags: demo_enabld/,
    );
  });

  it('enable pgvector', async () => {
    expect(
      await query(database, sql`select '[1,2,3]'::vector(3) <-> '[1,2,4]'::vector(3) as d`),
    ).toEqual([{ d: 1 }]);
  });

  it('release the advisory lock after migrating', async () => {
    expect(await advisoryLocks(database)).toEqual([{ n: 0 }]);
  });
});

describe('migrations through postgres.js (the production driver)', () => {
  let pg: PGlite;
  let server: PGLiteSocketServer;
  let url: string;
  beforeAll(async () => {
    pg = await PGlite.create({ extensions: { vector } });
    const port = await freePort();
    server = new PGLiteSocketServer({ db: pg, port, host: '127.0.0.1' });
    await server.start();
    url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  });
  afterAll(async () => {
    await server.stop();
    await pg.close();
  });

  it('apply twice without error and never re-seed a flag someone turned on', async () => {
    const first = await openDatabase({ DATABASE_URL: url, DATABASE_URL_UNPOOLED: url });
    await first.db.update(flags).set({ value: true }).where(eq(flags.key, 'demo_enabled'));
    await first.close();

    const second = await openDatabase({ DATABASE_URL: url, DATABASE_URL_UNPOOLED: url });
    try {
      const rows = await second.db.select().from(flags).orderBy(flags.key);
      expect(rows.map((r) => [r.key, r.value])).toEqual([
        ['demo_enabled', true],
        ['family_enabled', false],
        ['generation_enabled', false],
      ]);
      expect(
        await query(second, sql`select count(*)::int as n from drizzle.__drizzle_migrations`),
      ).toEqual([{ n: 18 }]);
      // The library content (F31, F56, F52) is seeded at start-up, once however often it starts.
      expect(
        await query(second, sql`select c.slug, c.status, c.family_id, v.version from campaigns c join campaign_versions v on v.campaign_id = c.id order by c.slug`), // prettier-ignore
      ).toEqual([
        { slug: 'dragonfall-keep', status: 'approved', family_id: null, version: 1 },
        { slug: 'fantasy-oneshot', status: 'approved', family_id: null, version: 1 },
        { slug: 'pirates-oneshot', status: 'approved', family_id: null, version: 1 },
        { slug: 'scifi-oneshot', status: 'approved', family_id: null, version: 1 },
      ]);
      expect(await advisoryLocks(second)).toEqual([{ n: 0 }]);
    } finally {
      await second.close();
    }
  });
});
