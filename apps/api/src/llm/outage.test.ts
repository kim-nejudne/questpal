import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { OUTAGE_MS, OutageService } from './outage.js';

let database: Database;
let clock: Date;
let alerts: AlertService;
let flags: FlagsService;
let outage: OutageService;

const at = (minute: number) => (clock = new Date(Date.UTC(2027, 2, 10, 12, 0) + minute * 60_000));
const outageAlerts = () => alerts.sent.filter((a) => /demo_enabled off/.test(a.title));

beforeAll(async () => {
  database = await testDatabase();
});
afterAll(() => database.close());
beforeEach(async () => {
  at(0);
  alerts = new AlertService({}, database.db, () => clock);
  flags = new FlagsService(database.db, () => clock, alerts);
  await flags.set('demo_enabled', true);
  alerts.sent.length = 0;
  outage = new OutageService(() => clock, flags);
});

describe('outage switch (spec §9.5)', () => {
  it('10 minutes of failed demo calls turn the demo off and alert once', async () => {
    for (let minute = 0; minute < 10; minute++) {
      at(minute);
      await outage.record(false);
    }
    expect(await flags.isEnabled('demo_enabled')).toBe(true);
    at(10);
    await outage.record(false);
    expect(await flags.isEnabled('demo_enabled')).toBe(false);
    // Calls still in flight keep failing: no second alert.
    for (let minute = 11; minute < 30; minute++) {
      at(minute);
      await outage.record(false);
    }
    expect(outageAlerts()).toHaveLength(1);
    expect(outageAlerts()[0]!.body).toMatch(/failed for 10 minutes/);
  });

  it('a success in between starts the 10 minutes again', async () => {
    for (const minute of [0, 5, 9]) {
      at(minute);
      await outage.record(false);
    }
    await outage.record(true);
    // Without the success, minute 10 would have tripped it; now the run starts at 12.
    for (const minute of [12, 18, 21]) {
      at(minute);
      await outage.record(false);
    }
    expect(await flags.isEnabled('demo_enabled')).toBe(true);
    at(22);
    await outage.record(false);
    expect(await flags.isEnabled('demo_enabled')).toBe(false);
    expect(outageAlerts()).toHaveLength(1);
  });

  it('two failures far apart are not an outage', async () => {
    await outage.record(false);
    at(OUTAGE_MS / 60_000 + 30);
    await outage.record(false);
    expect(await flags.isEnabled('demo_enabled')).toBe(true);
    expect(outageAlerts()).toHaveLength(0);
  });

  it('a demo Kim already switched off sends no outage alert', async () => {
    await flags.set('demo_enabled', false);
    alerts.sent.length = 0;
    for (const minute of [0, 5, 10]) {
      at(minute);
      await outage.record(false);
    }
    expect(outageAlerts()).toHaveLength(0);
  });
});
