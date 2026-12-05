// F72: `/family/generate`'s API over HTTP with the fake pipeline: a parent's run passes the gate,
// goes on in the background on the family budget, is followed as phases by its own family only,
// alerts when done, and duplicates, a kill switch, a rejected idea and a spent budget are answered.
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  MODELS,
  type AdminInvite,
  type FamilyGenerationRun,
  type FamilyGenerationStart,
  type GenerationInputs,
  type LibraryView,
} from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { familyMembers, generationRuns, spendLedger, user } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { FamilyGenerationService, STALE_RUN_MS } from './family-generation.js';
import { GenerationService } from './generation.service.js';
import { CAPS, FAMILY_GENERATION_FLOOR } from '../spend/caps.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const inputs = (idea?: string, over: Partial<GenerationInputs> = {}): GenerationInputs => ({
  themeId: 'underwater',
  length: 'one-shot',
  ageGroup: '9-10',
  tone: 'adventurous',
  partySize: 2,
  ...(idea && { idea }),
  ...over,
});

describe('family generation', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let admin: string;
  let alerts: AlertService;
  /** The generation alerts only (a spend threshold may alert too). */
  const done = () => alerts.sent.filter((a) => a.title.startsWith('QuestPal: your new campaign'));
  let ipSeq = 0;

  const call = (path: string, cookie: string, body?: unknown) =>
    fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.7.0.${++ipSeq}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  const parent = async (email: string) => {
    const { url } = (await (await call('admin/invites', admin, {})).json()) as AdminInvite;
    const token = url.split('/invite/')[1]!;
    await call('invites/redeem', '', { token, email, password: PASSWORD });
    const cookie = cookieOf(await call('auth/sign-in/email', '', { email, password: PASSWORD }));
    const [m] = await database.db
      .select({ familyId: familyMembers.familyId })
      .from(familyMembers)
      .innerJoin(user, eq(user.id, familyMembers.userId))
      .where(eq(user.email, email));
    return { cookie, familyId: m!.familyId };
  };
  const generate = async (cookie: string, body: GenerationInputs) => {
    const res = await call('family/generate', cookie, body);
    expect(res.status).toBe(200);
    return (await res.json()) as FamilyGenerationStart;
  };
  const runOf = async (cookie: string, id: string) =>
    (await (await call(`family/generation-runs/${id}`, cookie)).json()) as FamilyGenerationRun;
  /** Polls the run as the page does, until it ends. */
  const finished = (cookie: string, id: string) =>
    vi.waitFor(
      async () => {
        const run = await runOf(cookie, id);
        if (run.status === 'running') throw new Error('still running');
        return run;
      },
      { timeout: 30_000, interval: 50 },
    );

  let ann: { cookie: string; familyId: string };
  let bo: { cookie: string; familyId: string };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    alerts = app.get(AlertService);
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await call('auth/reset-password', '', { token: link.split('#')[1], newPassword: PASSWORD });
    admin = cookieOf(
      await call('auth/sign-in/email', '', { email: 'kim@example.com', password: PASSWORD }),
    );
    ann = await parent('ann@example.com');
    bo = await parent('bo@example.com');
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });
  beforeEach(async () => {
    const flags = app.get(FlagsService);
    await flags.set('generation_enabled', true);
    await flags.set('family_enabled', true);
    alerts.sent.length = 0;
  });

  it('only a family’s parent can generate or read a run', async () => {
    const id = '00000000-0000-4000-8000-000000000009';
    expect((await call('family/generate', '', inputs())).status).toBe(401);
    expect((await call(`family/generation-runs/${id}`, '')).status).toBe(401);
    expect((await call('family/generate', admin, inputs())).status).toBe(403); // no family
    expect(await database.db.select().from(generationRuns)).toEqual([]);
  });

  it('passes the gate, runs in the background on the family budget, shows phases and alerts when done', async () => {
    const idea = 'A seahorse who lost her crown';
    const start = await generate(ann.cookie, inputs(idea));
    expect(start).toEqual({ status: 'running', runId: expect.any(String) });
    const runId = (start as { runId: string }).runId;

    const run = await finished(ann.cookie, runId);
    expect(run).toMatchObject({ status: 'stored', budget: false, campaignId: expect.any(String) });
    expect(run.phases.map((p) => p.phase)).toEqual([
      'outline',
      'world',
      'chapters',
      'rules',
      'safety',
    ]);
    expect(run.phases.every((p) => p.state === 'done')).toBe(true);
    expect(run.scores).toEqual({ themeFit: expect.any(Number), ageFit: expect.any(Number) });
    // The phases only: no step codes, costs or call ids reach the page.
    expect(JSON.stringify(run)).not.toMatch(/llmCallId|costUsd|issues|fixes/);

    // The family's own run, paid from the family category, and its draft is in its library.
    const [row] = await database.db.select().from(generationRuns).where(eq(generationRuns.id, runId)); // prettier-ignore
    expect(row).toMatchObject({ familyId: ann.familyId, category: 'family' });
    const ledger = await database.db.select().from(spendLedger);
    expect(ledger.length).toBeGreaterThan(0);
    expect(new Set(ledger.map((l) => l.category))).toEqual(new Set(['family']));
    const library = (await (await call('family/library', ann.cookie)).json()) as LibraryView;
    expect(library.campaigns.find((c) => c.id === run.campaignId)).toMatchObject({
      source: 'family',
      status: 'draft',
    });

    // One alert, naming nothing the family wrote or the model made.
    await vi.waitFor(() => expect(done()).toHaveLength(1));
    expect(done()[0]!.title).toBe('QuestPal: your new campaign is ready');
    expect(JSON.stringify(alerts.sent)).not.toMatch(/seahorse|crown/i);

    // Another family can't read it.
    expect((await call(`family/generation-runs/${runId}`, bo.cookie)).status).toBe(404);

    // The same inputs again offer the existing campaign, with no new run or call.
    const runs = (await database.db.select().from(generationRuns)).length;
    const calls = (await database.db.select().from(spendLedger)).length;
    expect(await generate(ann.cookie, inputs(`  a SEAHORSE who lost   her crown `))).toEqual({
      status: 'duplicate',
      campaignId: run.campaignId,
      title: expect.any(String),
    });
    expect((await database.db.select().from(generationRuns)).length).toBe(runs);
    expect((await database.db.select().from(spendLedger)).length).toBe(calls);
    // Duplicates are per family: the other family runs its own.
    expect(await generate(bo.cookie, inputs(idea))).toMatchObject({ status: 'running' });
    await vi.waitFor(() => expect(done()).toHaveLength(2), { timeout: 30_000 });
  });

  it('a second request while one runs is refused, then allowed once it ended', async () => {
    // The first run is held before it starts, so the second request surely arrives meanwhile.
    const generation = app.get(GenerationService);
    const real = generation.run.bind(generation);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const spy = vi.spyOn(generation, 'run').mockImplementation(async (i, o) => {
      await held;
      return real(i, o);
    });
    try {
      const first = call('family/generate', ann.cookie, inputs(undefined, { themeId: 'space-station' })); // prettier-ignore
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      const busy = await call('family/generate', ann.cookie, inputs(undefined, { themeId: 'pirates' })); // prettier-ignore
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({ error: 'generation_running' });
      expect(spy).toHaveBeenCalledTimes(1);
      release();
      const ok = await first;
      expect(ok.status).toBe(200);
      await finished(ann.cookie, ((await ok.json()) as { runId: string }).runId);
    } finally {
      release();
      spy.mockRestore();
    }
    // Once it ended, the family can start another.
    const next = await generate(ann.cookie, inputs(undefined, { themeId: 'pirates' }));
    expect(next.status).toBe('running');
    await finished(ann.cookie, (next as { runId: string }).runId);
  });

  it('an idea the gate turns away is answered at once: no run goes on, no alert', async () => {
    expect(await generate(ann.cookie, inputs('see https://example.com for ideas'))).toEqual({
      status: 'rejected',
    });
    const [row] = await database.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.status, 'rejected'));
    expect(row!.inputs).not.toHaveProperty('idea'); // the words are never stored
    expect(done()).toEqual([]);
  });

  it('a run lost to an API restart (still running after 20 minutes) shows as stopped', async () => {
    const [row] = await database.db
      .insert(generationRuns)
      .values({
        familyId: ann.familyId,
        category: 'family',
        inputs: {},
        status: 'expanded',
        steps: [],
        createdAt: new Date(Date.now() - STALE_RUN_MS - 60_000),
      })
      .returning({ id: generationRuns.id });
    const run = await runOf(ann.cookie, row!.id);
    expect(run).toMatchObject({ status: 'failed', campaignId: null });
    expect(run.phases[0]).toEqual({ phase: 'outline', state: 'stopped' });
  });

  it('an error after the run (reading the answer) still answers, and frees the family', async () => {
    await app.get(FlagsService).set('generation_enabled', false);
    const service = app.get(FamilyGenerationService) as unknown as { answer: () => Promise<never> };
    const spy = vi.spyOn(service, 'answer').mockRejectedValueOnce(new Error('db down'));
    try {
      expect(await generate(ann.cookie, inputs('A whale choir'))).toEqual({
        status: 'failed',
        budget: false,
      });
    } finally {
      spy.mockRestore();
    }
    expect(await generate(ann.cookie, inputs('A whale choir'))).toEqual({ status: 'paused' });
    expect(done()).toEqual([]); // it never left the gate
  });

  it('with generation_enabled off, nothing runs', async () => {
    await app.get(FlagsService).set('generation_enabled', false);
    const before = (await database.db.select().from(generationRuns)).length;
    expect(await generate(ann.cookie, inputs('A whale choir'))).toEqual({ status: 'paused' });
    expect((await database.db.select().from(generationRuns)).length).toBe(before);
  });

  it('a family budget below the generation floor stops the run, shown as the budget', async () => {
    const [held] = await database.db
      .insert(spendLedger)
      .values({
        category: 'family',
        amountUsd: CAPS.family.lifetime - FAMILY_GENERATION_FLOOR + 0.5,
        status: 'settled',
        model: MODELS.opus,
        purpose: 'generation',
        createdAt: new Date(),
      })
      .returning({ id: spendLedger.id });
    try {
      const start = await generate(ann.cookie, inputs(undefined, { themeId: 'dinosaurs' }));
      const run = await finished(ann.cookie, (start as { runId: string }).runId);
      expect(run).toMatchObject({ status: 'failed', budget: true, campaignId: null });
      expect(run.phases[0]).toEqual({ phase: 'outline', state: 'stopped' });
      await vi.waitFor(() => expect(done()).toHaveLength(1));
      expect(done()[0]!.title).toBe('QuestPal: your new campaign didn’t finish');
    } finally {
      await database.db.delete(spendLedger).where(eq(spendLedger.id, held!.id));
    }
  });
});
