import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { seedTestOneShot } from '../play/seed.js';
import { migrateLocked, type Database } from './database.js';
import * as schema from './schema.js';

/**
 * In-process Postgres with pgvector for tests and dev: `memory` or a data directory. Runs pending
 * migrations and seeds the test one-shot as a library campaign.
 */
export async function openPglite(dataDir: string): Promise<Database> {
  const client = await PGlite.create(dataDir === 'memory' ? undefined : dataDir, {
    extensions: { vector },
  });
  const db = drizzle(client, { schema });
  await migrateLocked(db, migrate);
  await seedTestOneShot(db);
  return {
    db,
    close: async () => {
      if (!client.closed) await client.close();
    },
  };
}
