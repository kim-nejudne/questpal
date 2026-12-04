import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp } from './create-app.js';
import type { Database } from './db/database.js';
import { testDatabase } from './db/test-db.js';

describe('health', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close(); // closes the database too (DbModule)
  });

  it('GET /api/health is 200 {ok: true}', async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('an unknown /api/ path is a JSON 404', async () => {
    const res = await fetch(`${base}/api/x`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toMatchObject({ statusCode: 404 });
  });

  it('GET /api/health/db is 200 {ok: true, db: true} with PGlite', async () => {
    const res = await fetch(`${base}/api/health/db`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: true });
  });

  // Last: it closes the database under the running app.
  it('app.close() ends the database pool', async () => {
    const other = await testDatabase();
    const otherApp = await createApp(other, { logger: false });
    await otherApp.close();
    await expect(other.db.execute('select 1')).rejects.toThrow();
  });

  it('when the database fails, /api/health/db is 503 {ok: false, db: false} and /api/health stays 200', async () => {
    await database.close();
    const res = await fetch(`${base}/api/health/db`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, db: false });
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });
});
