import { costOf, MODELS } from '@questpal/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/database.js';
import { alertsSent, flags, llmCalls, spendLedger, type SpendCategory } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { OutageService } from '../llm/outage.js';
import { LlmService } from '../llm/llm.service.js';
import { SpendService } from '../spend/spend.service.js';
import { AlertService, ERROR_SPIKE } from './alert.service.js';

let database: Database;
let clock: Date;
let alerts: AlertService;
let spend: SpendService;

beforeAll(async () => {
  database = await testDatabase();
});
afterAll(() => database.close());
beforeEach(async () => {
  await database.db.delete(spendLedger);
  await database.db.delete(alertsSent);
  await database.db.delete(llmCalls);
  await database.db.update(flags).set({ value: false });
  clock = new Date('2027-03-10T12:00:00Z');
  alerts = new AlertService({}, database.db, () => clock);
  spend = new SpendService(database.db, () => clock, alerts);
});
afterEach(() => vi.unstubAllGlobals());

/** Spend already settled today in a category. */
const spent = (category: SpendCategory, amountUsd: number) =>
  database.db.insert(spendLedger).values({
    category,
    amountUsd,
    status: 'settled',
    model: MODELS.sonnet,
    purpose: 'dm',
    sessionId: category === 'demo' ? 'guest-1' : null,
    createdAt: clock,
  });
const titles = () => alerts.sent.map((a) => a.title);

describe('spend thresholds', () => {
  it('each 50/80/100% threshold of a category cap fires once', async () => {
    await spent('demo', 0.76); // daily cap $1.50
    await spend.checkThresholds('demo');
    await spend.checkThresholds('demo');
    expect(titles()).toEqual(['QuestPal spend: demo daily 50%']);
    expect(alerts.sent[0]!.body).toBe('demo daily 2027-03-10: $0.76 of $1.50 cap (50% threshold)');

    await spent('demo', 0.45);
    await spend.checkThresholds('demo');
    await spent('demo', 0.29);
    await spend.checkThresholds('demo');
    await spend.checkThresholds('demo');
    expect(titles()).toEqual([
      'QuestPal spend: demo daily 50%',
      'QuestPal spend: demo daily 80%',
      'QuestPal spend: demo daily 100%',
    ]);
  });

  it('a new UTC day starts the daily thresholds again; the month keeps counting', async () => {
    await spent('demo', 0.8);
    await spend.checkThresholds('demo');
    clock = new Date('2027-03-11T00:00:00Z');
    await spent('demo', 0.8);
    await spend.checkThresholds('demo');
    expect(titles()).toEqual(['QuestPal spend: demo daily 50%', 'QuestPal spend: demo daily 50%']);
    expect(alerts.sent[1]!.body).toContain('2027-03-11');
  });

  it('a settle that crosses a threshold alerts', async () => {
    const usage = { input_tokens: 0, output_tokens: 10_000 };
    const cost = costOf(usage, MODELS.sonnet);
    await spent('family', 12.5 - cost / 2); // family lifetime cap $25
    await spend.checkThresholds('family');
    expect(alerts.sent).toEqual([]);

    const r = await spend.reserve('family', 1, { model: MODELS.sonnet, purpose: 'dm' });
    if (!r.ok) throw new Error('reserve refused');
    await spend.settle(r.reservationId, usage);
    expect(titles()).toEqual(['QuestPal spend: family lifetime 50%']);
  });

  it('a refusal at a category cap alerts 100% once, even below the exact amount', async () => {
    await spent('reserve', 2.99); // reserve lifetime cap $3
    const scope = { model: MODELS.sonnet, purpose: 'generation' } as const;
    expect(await spend.reserve('reserve', 0.05, scope)).toEqual({ ok: false, cap: 'lifetime' });
    expect(await spend.reserve('reserve', 0.05, scope)).toEqual({ ok: false, cap: 'lifetime' });
    const full = alerts.sent.filter((a) => a.title.endsWith('100%'));
    expect(full).toEqual([
      {
        title: 'QuestPal spend: reserve lifetime 100%',
        body: 'reserve lifetime: $2.99 of $3.00 cap (100% threshold, cap reached: calls refused)',
      },
    ]);
  });

  it('a per-session refusal is routine and never alerts', async () => {
    const scope = { model: MODELS.sonnet, purpose: 'dm', sessionId: 'guest-1' } as const;
    expect((await spend.reserve('demo', 0.3, scope)).ok).toBe(true);
    expect(await spend.reserve('demo', 0.01, scope)).toEqual({ ok: false, cap: 'session' });
    expect(alerts.sent).toEqual([]);
  });

  it('a threshold that fired is not repeated after a restart (a new AlertService)', async () => {
    await spent('testing', 10); // testing lifetime cap $19
    await spend.checkThresholds('testing');
    const restarted = new AlertService({}, database.db, () => clock);
    await new SpendService(database.db, () => clock, restarted).checkThresholds('testing');
    expect(titles()).toEqual(['QuestPal spend: testing lifetime 50%']);
    expect(restarted.sent).toEqual([]);
  });
});

describe('error spikes', () => {
  const minutes = (n: number) => (clock = new Date(clock.getTime() + n * 60_000));

  it(`${ERROR_SPIKE.count} API errors inside 5 minutes alert once, then not again for an hour`, () => {
    for (let i = 0; i < 4; i++) {
      alerts.llmError('demo', 'api_529');
      minutes(1);
    }
    expect(alerts.sent).toEqual([]);
    alerts.llmError('family', 'timeout');
    expect(alerts.sent).toEqual([
      {
        title: 'QuestPal error spike',
        body: '5 API errors in 5 minutes: demo api_529 x4, family timeout x1',
      },
    ]);
    alerts.llmError('demo', 'api_529');
    minutes(50);
    for (let i = 0; i < 5; i++) alerts.llmError('demo', 'api_529');
    expect(alerts.sent).toHaveLength(1);
    minutes(10); // an hour after the first spike; the suppressed errors have left the window
    for (let i = 0; i < 4; i++) alerts.llmError('demo', 'api_529');
    expect(alerts.sent).toHaveLength(1);
    alerts.llmError('demo', 'api_529');
    expect(alerts.sent).toHaveLength(2);
  });

  it('HTTP 5xx answers count with failed LLM calls, by status only', () => {
    for (let i = 0; i < 3; i++) alerts.llmError('demo', 'api_529');
    alerts.httpError(500);
    expect(alerts.sent).toEqual([]);
    alerts.httpError(504);
    expect(alerts.sent).toEqual([
      {
        title: 'QuestPal error spike',
        body: '5 API errors in 5 minutes: demo api_529 x3, http 500 x1, http 504 x1',
      },
    ]);
  });

  it('errors spread wider than the window never make a spike', () => {
    for (let i = 0; i < 20; i++) {
      alerts.llmError('demo', 'api_529');
      minutes(3);
    }
    expect(alerts.sent).toEqual([]);
  });
});

describe('ntfy', () => {
  it('with NTFY_TOPIC set, an alert is POSTed to ntfy.sh/<topic> and not kept in memory', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const live = new AlertService({ ntfyTopic: 'test-topic' }, database.db, () => clock);
    live.killSwitch('demo_enabled', false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ntfy.sh/test-topic');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { Title: 'QuestPal kill switch: demo_enabled off' },
      body: 'demo_enabled turned off',
    });
    expect(live.sent).toEqual([]);
  });

  it('a failing ntfy never throws into the caller', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const live = new AlertService({ ntfyTopic: 'test-topic' }, database.db, () => clock);
    expect(() => live.killSwitch('demo_enabled', true)).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve)); // let the rejection settle
  });

  it('a spend alert whose send failed is sent again by the next check', async () => {
    const fetchMock = vi.fn(async () => new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const live = new AlertService({ ntfyTopic: 'test-topic' }, database.db, () => clock);
    const liveSpend = new SpendService(database.db, () => clock, live);
    await spent('testing', 10);
    await liveSpend.checkThresholds('testing');
    await vi.waitFor(async () => expect(await database.db.select().from(alertsSent)).toEqual([]));

    fetchMock.mockImplementation(async () => new Response('{}'));
    await liveSpend.checkThresholds('testing');
    await liveSpend.checkThresholds('testing');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(alertsSent)).toHaveLength(1);
  });
});

describe('alert text', () => {
  // A kid's name and action that pass through every path that raises alerts.
  const KID = { first: 'Mia', last: 'Okonkwo' };
  const playerText = `<player_action>${KID.first} ${KID.last} opens the dragon door</player_action>`;

  it('holds ids, categories, codes and amounts only: never player text', async () => {
    const flagsService = new FlagsService(database.db, () => clock, alerts);
    const outage = new OutageService(() => clock, flagsService);
    const llm = new LlmService(
      { mode: 'fake', keys: {} },
      spend,
      database.db,
      () => clock,
      alerts,
      outage,
    );
    const familyDm = {
      category: 'family' as const,
      purpose: 'dm' as const,
      model: MODELS.sonnet,
      system: [{ text: `The party: ${KID.first} ${KID.last}, a brave knight.` }],
      messages: [{ role: 'user' as const, content: playerText }],
    };

    // Spend: a successful call (costing far more than $0.0001) crosses family's 50% and 80%.
    await spent('family', 19.9999);
    expect((await llm.call(familyDm)).ok).toBe(true);
    // Errors: calls that fail mid-stream (a throwing onText) make a spike.
    for (let i = 0; i < ERROR_SPIKE.count; i++) {
      const failed = await llm.call({
        ...familyDm,
        onText: () => {
          throw new Error(`${KID.first} broke it`);
        },
      });
      expect(failed).toMatchObject({ ok: false, reason: 'error', error: 'internal' });
    }
    // Kill switch.
    await flagsService.set('family_enabled', true);

    expect(titles()).toEqual([
      'QuestPal spend: family lifetime 50%',
      'QuestPal spend: family lifetime 80%',
      'QuestPal error spike',
      'QuestPal kill switch: family_enabled on',
    ]);
    for (const a of alerts.sent) {
      const text = `${a.title}\n${a.body}`;
      expect(text).not.toContain(KID.first);
      expect(text).not.toContain(KID.last);
      expect(text).not.toContain('dragon');
      expect(text).not.toContain('player_action');
    }
  });
});
