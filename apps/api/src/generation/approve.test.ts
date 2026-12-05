// F49: /admin/generate's API over HTTP with the fake LLM: only an admin generates, reads and
// approves; the stream shows each step; approving a demo theme's campaign puts it in /demo.
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  AdminApproval,
  AdminCampaignView,
  AdminGenerationRun,
  DemoOneShotCard,
  GenerationEvent,
  GenerationInputs,
} from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import {
  campaigns,
  campaignVersions,
  families,
  generationRuns,
  spendLedger,
  user,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const inputs = (themeId: GenerationInputs['themeId'], idea: string): GenerationInputs => ({
  themeId,
  length: 'one-shot',
  ageGroup: '9-10',
  tone: 'adventurous',
  partySize: 2,
  idea,
});

describe('admin generation and approval', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let cookie: string;

  const call = (path: string, body?: unknown, headers: Record<string, string> = { cookie }) =>
    fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.webOrigin,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function generate(body: GenerationInputs): Promise<GenerationEvent[]> {
    const res = await call('admin/generate', body);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    return (await res.text())
      .split('\n\n')
      .map((f) => f.split('\n').find((l) => l.startsWith('data: ')))
      .filter((l) => l !== undefined)
      .map((l) => JSON.parse(l.slice(6)) as GenerationEvent);
  }

  async function stored(body: GenerationInputs): Promise<string> {
    const done = (await generate(body)).at(-1);
    if (done?.type !== 'done' || done.outcome.status !== 'stored') throw new Error('not stored');
    return done.outcome.campaignId;
  }

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await call('auth/reset-password', { token: link.split('#')[1], newPassword: PASSWORD }, {});
    const res = await call(
      'auth/sign-in/email',
      { email: 'kim@example.com', password: PASSWORD },
      {},
    );
    cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });
  beforeEach(async () => {
    const flags = app.get(FlagsService);
    await flags.set('generation_enabled', true);
    await flags.set('demo_enabled', true);
  });

  it('only an admin generates, reads a run or campaign, or approves', async () => {
    const id = '00000000-0000-4000-8000-000000000009';
    const routes: [string, unknown?][] = [
      ['admin/generate', inputs('scifi', 'Robots at the fair')],
      [`admin/generation-runs/${id}`],
      [`admin/campaigns/${id}`],
      [`admin/campaigns/${id}/approve`, {}],
    ];
    for (const [path, body] of routes) expect((await call(path, body, {})).status).toBe(401);
    await database.db.update(user).set({ role: 'parent' });
    try {
      for (const [path, body] of routes) expect((await call(path, body)).status).toBe(403);
    } finally {
      await database.db.update(user).set({ role: 'admin' });
    }
    // Nothing ran: no run row, no spend.
    expect(await database.db.select().from(generationRuns)).toEqual([]);
    expect(await database.db.select().from(spendLedger)).toEqual([]);
  });

  it('streams the run id, each step as it finishes, then the stored outcome, on the reserve', async () => {
    const events = await generate(inputs('scifi', 'A comet made of jelly'));
    expect(events[0]).toEqual({ type: 'run', runId: expect.any(String) });
    const steps = events.flatMap((e) => (e.type === 'step' ? [e.step.step] : []));
    expect(steps.slice(0, 3)).toEqual(['gate', 'outline', 'expansion']);
    expect(steps).toContain('review');
    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', outcome: { status: 'stored' } });
    expect(done).not.toHaveProperty('outcome.campaign'); // the page loads it with the spoilers view

    // Every call was paid from the reserve.
    const ledger = await database.db.select().from(spendLedger);
    expect(ledger.length).toBeGreaterThan(0);
    expect(new Set(ledger.map((l) => l.category))).toEqual(new Set(['reserve']));

    // The run, as a page whose stream was cut would follow it.
    const runId = (events[0] as { runId: string }).runId;
    const run = (await (await call(`admin/generation-runs/${runId}`)).json()) as AdminGenerationRun;
    expect(run.status).toBe('stored');
    expect(run.steps.map((s) => s.step)).toEqual(steps);
    expect(run.campaignId).toBe((done as { outcome: { campaignId: string } }).outcome.campaignId);
  });

  it('a bad body is refused before the stream starts', async () => {
    const res = await call('admin/generate', { ...inputs('scifi', 'x'), idea: 'y'.repeat(201) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ fields: ['idea'] });
  });

  it('shows the draft with every spoiler and the review scores', async () => {
    const id = await stored(inputs('underwater', 'A lost pearl'));
    const res = await call(`admin/campaigns/${id}`);
    expect(res.status).toBe(200);
    const view = (await res.json()) as AdminCampaignView;
    expect(view).toMatchObject({ campaignId: id, status: 'draft', slug: null });
    expect(view.campaign.world.dmOnly.bigSecret).toBeTruthy(); // a spoiler
    expect(view.campaign.meta.themeId).toBe('underwater');
    expect(view.scores).toEqual({ themeFit: expect.any(Number), ageFit: expect.any(Number) });
    expect(view.costUsd).toBeGreaterThan(0);
  });

  it('approving a demo theme marks it approved and adds it to the demo one-shots', async () => {
    const oneShots = async () =>
      ((await (await call('demo/one-shots', undefined, {})).json()) as DemoOneShotCard[]).map(
        (c) => c.id,
      );
    expect(await oneShots()).toEqual(['test-oneshot']);
    const id = await stored(inputs('pirates', 'A parrot who hides treasure'));
    expect(await oneShots()).toEqual(['test-oneshot']); // a draft isn't offered

    const res = await call(`admin/campaigns/${id}/approve`, {});
    expect(res.status).toBe(200);
    expect((await res.json()) as AdminApproval).toEqual({
      status: 'approved',
      slug: 'pirates-oneshot',
    });
    expect(await oneShots()).toEqual(['test-oneshot', 'pirates-oneshot']);

    const [admin] = await database.db.select().from(user);
    const [v] = await database.db
      .select()
      .from(campaignVersions)
      .where(eq(campaignVersions.campaignId, id));
    expect(v!.approvedBy).toBe(admin!.id);
    expect(v!.approvedAt).toBeInstanceOf(Date);
    // The export seeds under the demo slug (F52) and names no person.
    const view = (await (await call(`admin/campaigns/${id}`)).json()) as AdminCampaignView;
    expect(view.status).toBe('approved');
    expect(view.campaign.meta.id).toBe('pirates-oneshot');
    expect(view.campaign.meta.approval).toEqual({
      approvedBy: 'admin',
      approvedAt: expect.any(String),
    });
    expect(JSON.stringify(view.campaign)).not.toContain('kim@example.com');

    // Approving twice is refused.
    expect((await call(`admin/campaigns/${id}/approve`, {})).status).toBe(409);

    // A newer pirates one-shot takes the demo slot over.
    const newer = await stored(inputs('pirates', 'A ship made of biscuits'));
    await call(`admin/campaigns/${newer}/approve`, {});
    const [old] = await database.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(old!.slug).toBeNull();
    expect(old!.status).toBe('approved');
    const cards = (await (await call('demo/one-shots', undefined, {})).json()) as DemoOneShotCard[];
    expect(cards.map((c) => c.id)).toEqual(['test-oneshot', 'pirates-oneshot']);
  });

  it('approving another theme marks it approved without a demo slot', async () => {
    const id = await stored(inputs('dinosaurs', 'A dinosaur bake sale'));
    const res = await call(`admin/campaigns/${id}/approve`, {});
    expect(await res.json()).toEqual({ status: 'approved', slug: null });
    const [c] = await database.db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(c!.status).toBe('approved');
  });

  it("a family's campaign and run are not found here", async () => {
    await database.db
      .insert(families)
      .values({ id: '00000000-0000-4000-8000-000000000001', name: 'Test family' });
    const [c] = await database.db
      .insert(campaigns)
      .values({
        familyId: '00000000-0000-4000-8000-000000000001',
        title: 'Ours',
        themeId: 'scifi',
      })
      .returning();
    const [run] = await database.db
      .insert(generationRuns)
      .values({ familyId: c!.familyId, category: 'family', inputs: {} })
      .returning();
    expect((await call(`admin/campaigns/${c!.id}`)).status).toBe(404);
    expect((await call(`admin/campaigns/${c!.id}/approve`, {})).status).toBe(404);
    expect((await call(`admin/generation-runs/${run!.id}`)).status).toBe(404);
    const [after] = await database.db.select().from(campaigns).where(eq(campaigns.id, c!.id));
    expect(after!.status).toBe('draft');
  });
});
