// F73: the approval screen's API over HTTP with the fake pipeline: a family's draft as a player-safe
// summary with scores, its spoilers only behind the parent PIN, part regeneration (H6) storing the
// next version with everything outside the part kept, and Approve putting it in the family library.
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  type AdminInvite,
  type Campaign,
  type CampaignSpoilers,
  type FamilyCampaignView,
  type FamilyGenerationRun,
  type FamilyGenerationStart,
  type LibraryView,
} from '@questpal/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import {
  campaignVersions,
  familyMembers,
  generationRuns,
  spendLedger,
  user,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { LlmService } from '../llm/llm.service.js';
import { inPart } from './repair.js';
import { keepMeta } from './request.js';
import { blendScores } from './review.js';

describe('part regeneration, pure parts', () => {
  it('a part’s patch stays inside it: below the part, or replacing it whole', () => {
    expect(inPart({ op: 'replace', path: '/npcs/0/public/short', value: '"x"' }, 'npcs.0')).toBe(true); // prettier-ignore
    expect(inPart({ op: 'replace', path: '/npcs/0', value: '{}' }, 'npcs.0')).toBe(true);
    expect(inPart({ op: 'add', path: '/chapters/1/dmOnly/scenes/-', value: '{}' }, 'chapters.1')).toBe(true); // prettier-ignore
    // Another part, a sibling with a longer index, and adding or removing the part itself.
    expect(inPart({ op: 'replace', path: '/world/name', value: '"x"' }, 'npcs.0')).toBe(false);
    expect(inPart({ op: 'replace', path: '/npcs/01/name', value: '"x"' }, 'npcs.0')).toBe(false);
    expect(inPart({ op: 'replace', path: '/npcs/10/name', value: '"x"' }, 'npcs.1')).toBe(false);
    expect(inPart({ op: 'remove', path: '/npcs/0' }, 'npcs.0')).toBe(false);
    expect(inPart({ op: 'add', path: '/npcs/0', value: '{}' }, 'npcs.0')).toBe(false);
    expect(inPart({ op: 'replace', path: '/meta/title', value: '"x"' }, 'meta')).toBe(true);
  });

  it('the version’s scores fold the part’s review into the previous version’s', () => {
    expect(blendScores({ themeFit: 5, ageFit: 5 }, { themeFit: 4, ageFit: 5 }, 12)).toEqual({
      themeFit: 4.9,
      ageFit: 5,
    });
    expect(blendScores({ themeFit: 4, ageFit: 3 }, { themeFit: 1, ageFit: 3 }, 1)).toEqual({
      themeFit: 1,
      ageFit: 3,
    });
  });

  it('meta stays the previous version’s, with the next number and only a new title or summary', () => {
    const meta = { id: 'gen-1', version: 2, title: 'Old', summary: { public: 'p', dmOnly: 'd' }, themeId: 'space' } as unknown as Campaign['meta']; // prettier-ignore
    const out = keepMeta(
      { meta: { id: 'x', version: 1, title: 'New', themeId: 'pirates' }, world: 1 },
      meta,
      3,
    );
    expect(out).toEqual({ meta: { ...meta, title: 'New', version: 3 }, world: 1 });
  });
});

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const INPUTS = {
  themeId: 'underwater',
  length: 'one-shot',
  ageGroup: '9-10',
  tone: 'adventurous',
  partySize: 2,
  idea: 'A seahorse who lost her crown',
};

describe('approval screen', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let ipSeq = 0;
  let ann: { cookie: string; familyId: string };
  let bo: { cookie: string; familyId: string };
  /** Ann's stored draft. */
  let draftId: string;

  const call = (path: string, cookie: string, body?: unknown) =>
    fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.8.0.${++ipSeq}`,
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
  const finished = (cookie: string, id: string) =>
    vi.waitFor(
      async () => {
        const run = (await (
          await call(`family/generation-runs/${id}`, cookie)
        ).json()) as FamilyGenerationRun;
        if (run.status === 'running') throw new Error('still running');
        return run;
      },
      { timeout: 30_000, interval: 50 },
    );
  const view = async (cookie: string, id = draftId) =>
    (await (await call(`family/campaigns/${id}`, cookie)).json()) as FamilyCampaignView;
  const versions = () =>
    database.db
      .select()
      .from(campaignVersions)
      .where(eq(campaignVersions.campaignId, draftId))
      .orderBy(asc(campaignVersions.version));
  /** Swaps a scenario for one call, still through LlmService and the fake (spend is real). */
  const swap = (from: string, to: string) => {
    const llm = app.get(LlmService);
    const real = llm.call.bind(llm);
    vi.spyOn(llm, 'call').mockImplementation((req) =>
      real(req.scenario === from ? { ...req, scenario: to } : req),
    );
  };
  /** Starts rewriting a part and waits for the run to end. */
  const rewrite = async (part: string, version: number) => {
    const res = await call(`family/campaigns/${draftId}/parts`, ann.cookie, { part, version });
    expect(res.status).toBe(200);
    const start = (await res.json()) as FamilyGenerationStart;
    expect(start).toEqual({ status: 'running', runId: expect.any(String) });
    return finished(ann.cookie, (start as { runId: string }).runId);
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const flags = app.get(FlagsService);
    await flags.set('generation_enabled', true);
    await flags.set('family_enabled', true);
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await call('auth/reset-password', '', { token: link.split('#')[1], newPassword: PASSWORD });
    const admin = cookieOf(
      await call('auth/sign-in/email', '', { email: 'kim@example.com', password: PASSWORD }),
    );
    const parent = async (email: string) => {
      const { url } = (await (await call('admin/invites', admin, {})).json()) as AdminInvite;
      await call('invites/redeem', '', { token: url.split('/invite/')[1]!, email, password: PASSWORD }); // prettier-ignore
      const cookie = cookieOf(await call('auth/sign-in/email', '', { email, password: PASSWORD }));
      const [m] = await database.db
        .select({ familyId: familyMembers.familyId })
        .from(familyMembers)
        .innerJoin(user, eq(user.id, familyMembers.userId))
        .where(eq(user.email, email));
      return { cookie, familyId: m!.familyId };
    };
    ann = await parent('ann@example.com');
    bo = await parent('bo@example.com');
    const start = (await (
      await call('family/generate', ann.cookie, INPUTS)
    ).json()) as FamilyGenerationStart;
    const run = await finished(ann.cookie, (start as { runId: string }).runId);
    draftId = run.campaignId!;
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });
  beforeEach(async () => {
    const flags = app.get(FlagsService);
    await flags.set('generation_enabled', true);
    await flags.set('family_enabled', true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows the family’s own draft as a player-safe summary with its fit scores', async () => {
    const v = await view(ann.cookie);
    expect(v).toMatchObject({
      id: draftId,
      status: 'draft',
      version: 1,
      themeId: 'underwater',
      length: 'one-shot',
      chapters: 1,
      scores: { themeFit: 5, ageFit: 5 },
    });
    expect(v.title).toBeTruthy();
    expect(v.hook).toBeTruthy();
    // No spoilers: the fixture's dmOnly text and the request's idea are absent.
    expect(JSON.stringify(v)).not.toMatch(/dmOnly|Asks for help|Two goblins|seahorse/);

    expect((await call(`family/campaigns/${draftId}`, '')).status).toBe(401);
    expect((await call(`family/campaigns/${draftId}`, bo.cookie)).status).toBe(404);
  });

  it('spoilers need the PIN', async () => {
    const path = `family/campaigns/${draftId}/spoilers`;
    // No PIN set yet: nothing to check against, so no spoilers.
    expect((await call(path, ann.cookie, { pin: '1234' })).status).toBe(409);
    expect((await call('family/pin', ann.cookie, { pin: '2468' })).status).toBe(200);
    expect((await call(path, ann.cookie, {})).status).toBe(400);
    const wrong = await call(path, ann.cookie, { pin: '1111' });
    expect(wrong.status).toBe(403);
    expect(JSON.stringify(await wrong.json())).not.toMatch(/Asks for help/);
    // Another family's campaign stays hidden even with that family's own right PIN.
    expect((await call('family/pin', bo.cookie, { pin: '1357' })).status).toBe(200);
    expect((await call(path, bo.cookie, { pin: '1357' })).status).toBe(404);

    const right = await call(path, ann.cookie, { pin: '2468' });
    expect(right.status).toBe(200);
    expect(right.headers.get('cache-control')).toBe('private, no-store');
    const s = (await right.json()) as CampaignSpoilers;
    expect(s.version).toBe(1);
    expect(s.sections.map((x) => x.key)).toContain('npcs.0');
    expect(JSON.stringify(s)).toMatch(/Asks for help/); // the baker's dmOnly role
  });

  it('a regenerated part bumps the version and keeps the rest', async () => {
    const run = await rewrite('npcs.0', 1);
    expect(run).toMatchObject({ status: 'stored', campaignId: draftId });

    const [v1, v2] = await versions();
    expect(v2!.version).toBe(2);
    const before = v1!.json as Campaign;
    const after = v2!.json as Campaign;
    expect(after.npcs[0]!.public.short).toBe('A sleepy baker who hums while she kneads.');
    expect(after.npcs[0]!.id).toBe(before.npcs[0]!.id);
    // Everything outside the part is as it was; meta only gains the version number.
    const { npcs: _a, meta: m2, ...rest2 } = after;
    const { npcs: _b, meta: m1, ...rest1 } = before;
    expect(rest2).toEqual(rest1);
    expect(after.npcs.slice(1)).toEqual(before.npcs.slice(1));
    expect(m2).toEqual({ ...m1, version: 2 });
    expect(v2!.inputHash).toBe(v1!.inputHash);
    expect(v2!.approvedAt).toBeNull();

    // The parent sees version 2, with the part's review folded into the scores (4 of 5 for theme).
    expect(await view(ann.cookie)).toMatchObject({
      version: 2,
      status: 'draft',
      scores: { themeFit: 4.9, ageFit: 5 },
    });
    // On the family budget, as a run of the family; still one draft in the library.
    const [row] = await database.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.campaignVersionId, v2!.id));
    expect(row).toMatchObject({ familyId: ann.familyId, category: 'family', status: 'stored' });
    expect(row!.steps.map((s) => s.step)).toEqual(['expansion', 'validate', 'balance', 'review']);
    const ledger = await database.db.select().from(spendLedger);
    expect(new Set(ledger.map((l) => l.category))).toEqual(new Set(['family']));
    const library = (await (await call('family/library', ann.cookie)).json()) as LibraryView;
    expect(library.campaigns.filter((c) => c.id === draftId)).toMatchObject([{ status: 'draft' }]);
  });

  it('a patch outside the part fails the run and stores nothing', async () => {
    swap('generation-part', 'generation-part-outside');
    const run = await rewrite('npcs.0', 2);
    expect(run.status).toBe('failed');
    expect((await versions()).map((v) => v.version)).toEqual([1, 2]);
    const [row] = await database.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.familyId, ann.familyId))
      .orderBy(asc(generationRuns.createdAt))
      .then((rows) => rows.slice(-1));
    expect(row!.steps.at(-1)).toMatchObject({ step: 'expansion', status: 'failed', error: 'scope' }); // prettier-ignore
  });

  it('refuses a stale version, an unknown part, the heroes and another family', async () => {
    const path = `family/campaigns/${draftId}/parts`;
    const stale = await call(path, ann.cookie, { part: 'npcs.0', version: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: 'stale_version' });
    expect((await call(path, ann.cookie, { part: 'npcs.9', version: 2 })).status).toBe(400);
    expect((await call(path, ann.cookie, { part: 'archetypes', version: 2 })).status).toBe(400);
    // A prototype key is not a section (and must not start a paid run).
    expect((await call(path, ann.cookie, { part: 'constructor', version: 2 })).status).toBe(400);
    expect((await call(path, ann.cookie, { part: 'npcs/0', version: 2 })).status).toBe(400);
    expect((await call(path, bo.cookie, { part: 'npcs.0', version: 2 })).status).toBe(404);
    await app.get(FlagsService).set('family_enabled', false);
    expect(await (await call(path, ann.cookie, { part: 'npcs.0', version: 2 })).json()).toEqual({
      status: 'paused',
    });
    expect((await versions()).length).toBe(2);
  });

  it('Approve saves the version the parent saw to the family library', async () => {
    const path = `family/campaigns/${draftId}/approve`;
    expect((await call(path, bo.cookie, { version: 2 })).status).toBe(404);
    expect((await call(path, ann.cookie, { version: 1 })).status).toBe(409); // stale
    const res = await call(path, ann.cookie, { version: 2 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'approved', version: 2 });

    const [, v2] = await versions();
    expect(v2!.approvedAt).toBeInstanceOf(Date);
    expect(v2!.approvedBy).toBeTruthy();
    expect((v2!.json as Campaign).meta.approval).toEqual({
      approvedBy: 'parent',
      approvedAt: expect.any(String),
    });
    expect((await view(ann.cookie)).status).toBe('approved');
    const library = (await (await call('family/library', ann.cookie)).json()) as LibraryView;
    expect(library.campaigns.find((c) => c.id === draftId)).toMatchObject({ status: 'approved' });
    expect((await call(`family/library/${draftId}/start`, ann.cookie, {})).status).toBe(201);

    // Approved: no more rewrites or approvals.
    const again = await call(path, ann.cookie, { version: 2 });
    expect(await again.json()).toMatchObject({ error: 'not_draft' });
    const part = await call(`family/campaigns/${draftId}/parts`, ann.cookie, { part: 'world', version: 2 }); // prettier-ignore
    expect(part.status).toBe(409);
  });
});
