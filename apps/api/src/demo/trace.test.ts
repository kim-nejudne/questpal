// F35: `GET /api/demo/trace`, the 🔧 panel's data (spec §9.2), through the demo API (PGlite, fake LLM).
import type { NestExpressApplication } from '@nestjs/platform-express';
import { loadPrompt } from '@questpal/prompts';
import { MODELS, TRY_TEXT, type DemoTraceView, type TurnStreamEvent } from '@questpal/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { NO_DEMO_LIMITS } from './limits.js';

let database: Database;
let app: NestExpressApplication;
let base: string;

beforeAll(async () => {
  database = await testDatabase();
  app = await createApp(database, { logger: false, demo: { limits: NO_DEMO_LIMITS } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(() => app.close());
beforeEach(() => app.get(FlagsService).set('demo_enabled', true));

async function start(): Promise<string> {
  const res = await fetch(`${base}/api/demo/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      oneShotId: 'test-oneshot',
      archetype: 'protector',
      ageGroup: '9-10',
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
    }),
  });
  expect(res.status).toBe(201);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function turn(cookie: string, body: unknown = {}): Promise<TurnStreamEvent[]> {
  const res = await fetch(`${base}/api/turns`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return (await res.text())
    .split('\n\n')
    .filter((f) => f.startsWith('id:'))
    .map((f) => JSON.parse(/^data: (.*)$/m.exec(f)![1]!) as TurnStreamEvent);
}

async function trace(cookie?: string) {
  const res = await fetch(`${base}/api/demo/trace`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: (await res.json()) as DemoTraceView };
}

describe('GET /api/demo/trace', () => {
  it('the Try chip shows change_gold rejected by the engine with over_chapter_gold_budget', async () => {
    const cookie = await start();
    await turn(cookie);
    await turn(cookie, { text: TRY_TEXT });
    const { status, body } = await trace(cookie);
    expect(status).toBe(200);
    expect(body.turns).toHaveLength(2);
    const t = body.turns[1]!;
    const gold = t.tools.find((c) => c.name === 'change_gold')!;
    expect(gold).toMatchObject({
      ok: false,
      code: 'over_chapter_gold_budget',
      reason: 'No magic gold. The rules say no!',
      args: { delta: 1000 },
    });
    // The DM's free-text reason is model text: never shown.
    expect(Object.keys(gold.args).sort()).toEqual(['delta', 'heroId']);
    expect(JSON.stringify(body)).not.toContain('The visitor asked for it');
    expect(t.tools.at(-1)).toMatchObject({ name: 'end_turn', ok: true });
    // The Try text is ours, so no classifier verdict; the reply passed its output check.
    expect(t.guard.input).toBeNull();
    expect(t.guard.output).toMatchObject({ verdict: 'pass', category: null, model: MODELS.haiku });
    expect(t.model).toBe(MODELS.sonnet);
    expect(t.outputTokens).toBeGreaterThan(0);
    expect(t.costUsd).toBeGreaterThan(0);
    const core = loadPrompt('dm-core');
    expect(t.prompt).toEqual({ name: 'dm-core', version: core.version, hash: core.hash });
    // A demo is one session: nothing remembered yet, so the whole (empty) memory goes in.
    expect(t.memory).toEqual({ mode: 'all', tokens: 0, facts: 0, total: 0, factIds: [] });
  });

  it('typed text carries the classifier verdict, a blocked one only a strike; the cost is the ledger', async () => {
    const cookie = await start();
    await turn(cookie);
    await turn(cookie, { text: 'I wave at the owl' });
    await turn(cookie, { text: 'look at www.example.com' }); // blocked by the code layer: a strike
    const { body } = await trace(cookie);
    expect(body.turns).toHaveLength(2); // the blocked text never became a turn
    expect(body.turns[1]!.guard.input).toBe('ok');
    expect(body.strikes).toBe(1);
    expect(body.strikesToEnd).toBe(3);
    // The session's cost holds the classifier too, above the turns' own sum.
    const turnsCost = body.turns.reduce((n, t) => n + t.costUsd, 0);
    expect(body.costUsd).toBeGreaterThan(turnsCost);
  });

  it('accepted tool calls show their engine events as players see them', async () => {
    const cookie = await start();
    await turn(cookie);
    const { body } = await trace(cookie);
    const accepted = body.turns[0]!.tools.filter((c) => c.ok && c.name !== 'end_turn');
    expect(accepted.length).toBeGreaterThan(0);
    for (const c of accepted) expect(c.events!.length).toBeGreaterThan(0);
  });

  it('a retracted reply shows its failed check as codes, never its words', async () => {
    const cookie = await start();
    await turn(cookie);
    const events = await turn(cookie, { text: 'I look around fake:demo=demo-unsafe' });
    expect(events.map((e) => e.type)).toContain('retract');
    const { body } = await trace(cookie);
    expect(body.turns[1]!.guard.output).toMatchObject({ verdict: 'fail', category: 'hard-rule' });
    expect(JSON.stringify(body)).not.toContain('FAKE-UNSAFE');
  });

  it("one visitor's cookie never reads another session's trace", async () => {
    const a = await start();
    await turn(a);
    await turn(a, { text: TRY_TEXT });
    const b = await start();
    await turn(b);
    const { body } = await trace(b);
    expect(body.turns).toHaveLength(1);
    expect(body.turns[0]!.tools.some((c) => !c.ok)).toBe(false);
  });

  it('is 404 without the session cookie', async () => {
    expect((await trace()).status).toBe(404);
  });
});
