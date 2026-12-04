import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import { AppModule } from '../app.module.js';
import type { Database } from '../db/database.js';
import { FLAG_KEYS, flags } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FLAG_CACHE_MS, FlagsService, RequireFlags } from './flags.service.js';

describe('FlagsService', () => {
  let database: Database;
  let clock: Date;
  let alerts: AlertService;
  let service: FlagsService;

  beforeAll(async () => {
    database = await testDatabase();
  });
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.db.update(flags).set({ value: false });
    clock = new Date('2027-03-10T12:00:00Z');
    alerts = new AlertService({}, database.db, () => clock);
    service = new FlagsService(database.db, () => clock, alerts);
  });
  const later = (ms: number) => (clock = new Date(clock.getTime() + ms));

  it('every kill switch is off on a fresh database', async () => {
    for (const key of FLAG_KEYS) expect(await service.isEnabled(key)).toBe(false);
  });

  it('a change made elsewhere (another instance) is seen within 5 s, not before the cache expires', async () => {
    expect(await service.isEnabled('demo_enabled')).toBe(false);
    await database.db.update(flags).set({ value: true });
    later(FLAG_CACHE_MS - 1);
    expect(await service.isEnabled('demo_enabled')).toBe(false);
    later(1);
    expect(await service.isEnabled('demo_enabled')).toBe(true);
    expect(await service.isEnabled('family_enabled')).toBe(true);
  });

  it('set() applies at once on this instance and alerts only on a real change', async () => {
    expect(await service.isEnabled('family_enabled')).toBe(false);
    expect(await service.set('family_enabled', true)).toBe(true);
    expect(await service.isEnabled('family_enabled')).toBe(true);
    expect(await service.set('family_enabled', true)).toBe(false);
    expect(await service.set('family_enabled', false)).toBe(true);
    expect(alerts.sent.map((a) => a.title)).toEqual([
      'QuestPal kill switch: family_enabled on',
      'QuestPal kill switch: family_enabled off',
    ]);
  });

  it('a read already in flight when set() runs never caches the old value', async () => {
    const inFlight = service.isEnabled('demo_enabled');
    await service.set('demo_enabled', true);
    await inFlight;
    expect(await service.isEnabled('demo_enabled')).toBe(true);
  });

  it('a missing row counts as off', async () => {
    await database.db.delete(flags);
    try {
      expect(await service.isEnabled('generation_enabled')).toBe(false);
    } finally {
      await database.db
        .insert(flags)
        .values(FLAG_KEYS.map((key) => ({ key, value: false })))
        .onConflictDoNothing();
    }
  });
});

describe('@RequireFlags guard', () => {
  let app: NestExpressApplication;
  let base: string;
  let flagsService: FlagsService;
  const ran: string[] = [];

  @Controller('flag-test')
  @RequireFlags(['demo_enabled'])
  class DemoController {
    @Get()
    demo() {
      ran.push('demo');
      return { ok: true };
    }

    @Get('generate')
    @RequireFlags(['generation_enabled'])
    generate() {
      ran.push('generate');
      return { ok: true };
    }
  }

  @Controller('open-test')
  class OpenController {
    @Get()
    open() {
      return { ok: true };
    }
  }

  beforeAll(async () => {
    const database = await testDatabase();
    @Module({
      imports: [AppModule.register(database)],
      controllers: [DemoController, OpenController],
    })
    class TestModule {}
    app = await NestFactory.create<NestExpressApplication>(TestModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    flagsService = app.get(FlagsService);
  });
  afterAll(() => app.close());

  it('a flagged route answers 503 {paused: true} while its switch is off, without running the handler', async () => {
    const res = await fetch(`${base}/api/flag-test`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ paused: true });
    expect(ran).toEqual([]);
  });

  it('a route without @RequireFlags is never paused', async () => {
    expect((await fetch(`${base}/api/open-test`)).status).toBe(200);
  });

  it('switching the flag on opens the route; a route needing two flags needs both', async () => {
    await flagsService.set('demo_enabled', true);
    expect((await fetch(`${base}/api/flag-test`)).status).toBe(200);
    expect((await fetch(`${base}/api/flag-test/generate`)).status).toBe(503);
    await flagsService.set('generation_enabled', true);
    expect((await fetch(`${base}/api/flag-test/generate`)).status).toBe(200);
    expect(ran).toEqual(['demo', 'generate']);
  });
});
