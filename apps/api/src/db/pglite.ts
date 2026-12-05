import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { seedTestOneShot } from '../play/seed.js';
import { inArray } from 'drizzle-orm';
import { migrateLocked, type Database } from './database.js';
import * as schema from './schema.js';
import { FLAG_KEYS, flags, type FlagKey } from './schema.js';

/**
 * In-process Postgres with pgvector for tests and dev: `memory` or a data directory. Runs pending
 * migrations, seeds the test one-shot as a library campaign and turns on `flagsOn` (DECISIONS 49).
 */
export async function openPglite(dataDir: string, flagsOn: string[] = []): Promise<Database> {
  const unknown = flagsOn.filter((f) => !(FLAG_KEYS as readonly string[]).includes(f));
  if (unknown.length) throw new Error(`PGLITE_FLAGS_ON has unknown flags: ${unknown.join(', ')}`);
  const client = await PGlite.create(dataDir === 'memory' ? undefined : dataDir, {
    extensions: { vector },
  });
  const db = drizzle(client, { schema });
  await migrateLocked(db, migrate);
  await seedTestOneShot(db);
  if (flagsOn.length)
    await db
      .update(flags)
      .set({ value: true })
      .where(inArray(flags.key, flagsOn as FlagKey[]));
  return {
    db,
    close: async () => {
      if (!client.closed) await client.close();
    },
  };
}
