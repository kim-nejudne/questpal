import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import type { Env } from '../config/env.js';
import { seedLibraryContent } from '../play/seed.js';
import * as schema from './schema.js';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export interface Database {
  db: Db;
  close(): Promise<void>;
}

// apps/api/drizzle, from src/db (tests, dev) and dist/db (build) alike.
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
// Any fixed key: a second API instance starting at the same time waits here instead of racing.
const MIGRATION_LOCK = 4_710_004;

export async function migrateLocked<D extends Db>(
  db: D,
  run: (db: D, config: { migrationsFolder: string }) => Promise<void>,
): Promise<void> {
  await db.execute(sql.raw(`select pg_advisory_lock(${MIGRATION_LOCK})`));
  try {
    await run(db, { migrationsFolder });
  } finally {
    // An unlock failure must not hide the migration's own error; ending the session releases it anyway.
    await db.execute(sql.raw(`select pg_advisory_unlock(${MIGRATION_LOCK})`)).catch(() => {});
  }
}

/**
 * Runs pending migrations over DATABASE_URL_UNPOOLED (one connection, so the advisory lock and the
 * migration share a session), then opens the pooled client. A pglite:// DATABASE_URL is one
 * in-process database for both (DECISIONS 24). Then seeds the hand-written library content
 * (DECISIONS 109); a seed that fails closes the database and fails the start.
 */
export async function openDatabase(
  env: Pick<Env, 'DATABASE_URL' | 'DATABASE_URL_UNPOOLED' | 'PGLITE_FLAGS_ON'>,
): Promise<Database> {
  const database = await openMigrated(env);
  try {
    await seedLibraryContent(database.db);
  } catch (err) {
    await database.close();
    throw err;
  }
  return database;
}

async function openMigrated(
  env: Pick<Env, 'DATABASE_URL' | 'DATABASE_URL_UNPOOLED' | 'PGLITE_FLAGS_ON'>,
): Promise<Database> {
  if (env.DATABASE_URL.startsWith('pglite://')) {
    // Dev dependency, loaded only here: the production image has no PGlite (DECISIONS 24).
    const { openPglite } = await import('./pglite.js');
    return openPglite(env.DATABASE_URL.slice('pglite://'.length), env.PGLITE_FLAGS_ON?.split(','));
  }

  const direct = postgres(env.DATABASE_URL_UNPOOLED, { max: 1, onnotice: () => {} });
  try {
    await migrateLocked(drizzle(direct, { schema }), migrate);
  } finally {
    await direct.end();
  }
  // Neon's pooler is PgBouncer in transaction mode: no named prepared statements. Idle connections
  // close after a minute so Neon can suspend (spec §13 Monitoring).
  const client = postgres(env.DATABASE_URL, {
    max: 5,
    prepare: false,
    idle_timeout: 60,
    onnotice: () => {},
  });
  return { db: drizzle(client, { schema }), close: () => client.end() };
}
