import type { Database } from './database.js';
import { openPglite } from './pglite.js';

/** A fresh, migrated in-memory database. Call once per test file (beforeAll) and close it in afterAll. */
export const testDatabase = (): Promise<Database> => openPglite('memory');
