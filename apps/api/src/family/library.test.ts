import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AdminInvite, LibraryView, StartedPlaythrough } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import {
  campaigns,
  campaignVersions,
  familyMembers,
  gameState,
  heroes,
  playthroughs,
  user,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';
import { seedLibraryContent } from '../play/seed.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const ONESHOT = JSON.parse(
  readFileSync(new URL('../../../../packages/shared/fixtures/test-oneshot.json', import.meta.url), 'utf8'), // prettier-ignore
) as { meta: Record<string, unknown> };

describe('family library', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let admin: string;
  let ipSeq = 0;

  const call = (path: string, cookie?: string, method = 'GET') =>
    fetch(`${base}/api/${path}`, {
      method,
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.3.0.${++ipSeq}`,
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: method === 'POST' ? '{}' : undefined,
    });
  const post = (path: string, body: unknown, cookie?: string) =>
    fetch(`${base}/api/${path}`, {
      method: 'POST',
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.3.1.${++ipSeq}`,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  /** A new family's parent, signed in, with the family's id. */
  const parent = async (email: string) => {
    const { url } = (await (await post('admin/invites', {}, admin)).json()) as AdminInvite;
    const token = url.split('/invite/')[1]!;
    expect((await post('invites/redeem', { token, email, password: PASSWORD })).status).toBe(201);
    const cookie = cookieOf(await post('auth/sign-in/email', { email, password: PASSWORD }));
    const [m] = await database.db
      .select({ familyId: familyMembers.familyId })
      .from(familyMembers)
      .innerJoin(user, eq(user.id, familyMembers.userId))
      .where(eq(user.email, email));
    return { cookie, familyId: m!.familyId };
  };
  const library = async (cookie: string) => {
    const res = await call('family/library', cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as LibraryView;
  };
  const start = (cookie: string, id: string) => call(`family/library/${id}/start`, cookie, 'POST');
  /** A campaign with one version of the test one-shot under a new title. */
  const addCampaign = async (
    title: string,
    over: Partial<typeof campaigns.$inferInsert> = {},
  ): Promise<string> => {
    const [c] = await database.db
      .insert(campaigns)
      .values({ title, themeId: 'fantasy', status: 'approved', ...over })
      .returning({ id: campaigns.id });
    await addVersion(c!.id, 1, title);
    return c!.id;
  };
  const addVersion = (campaignId: string, version: number, title: string) =>
    database.db.insert(campaignVersions).values({
      campaignId,
      version,
      json: { ...ONESHOT, meta: { ...ONESHOT.meta, title, version } },
    });
  const versionOf = async (playthroughId: string) => {
    const [row] = await database.db
      .select({ version: campaignVersions.version, frozen: campaignVersions.frozen })
      .from(playthroughs)
      .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
      .where(eq(playthroughs.id, playthroughId));
    return row;
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await post('auth/reset-password', { token: link.split('#')[1], newPassword: PASSWORD });
    admin = cookieOf(
      await post('auth/sign-in/email', { email: 'kim@example.com', password: PASSWORD }),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('needs a parent with a family', async () => {
    expect((await call('family/library')).status).toBe(401);
    expect((await call('family/library', admin)).status).toBe(403);
  });

  it('lists approved library campaigns and the family’s own, with player-safe fields only', async () => {
    const me = await parent('list@example.com');
    const other = await parent('list-other@example.com');
    await addCampaign('Library Draft', { status: 'draft' });
    const draft = await addCampaign('Our Draft', { familyId: me.familyId, status: 'draft' });
    const ours = await addCampaign('Our Quest', { familyId: me.familyId });
    await addCampaign('Our Old Quest', { familyId: me.familyId, status: 'archived' });
    await addCampaign('Their Quest', { familyId: other.familyId });

    const view = await library(me.cookie);
    const titles = view.campaigns.map((c) => c.title);
    expect(titles).toContain('Test Trail'); // the seeded library one-shot
    expect(titles).toEqual(expect.arrayContaining(['Our Draft', 'Our Quest']));
    expect(titles).not.toContain('Library Draft');
    expect(titles).not.toContain('Our Old Quest');
    expect(titles).not.toContain('Their Quest');
    expect(view.campaigns.find((c) => c.id === draft)).toMatchObject({ status: 'draft', source: 'family' }); // prettier-ignore
    expect(view.campaigns.find((c) => c.id === ours)).toEqual({
      id: ours,
      title: 'Our Quest',
      themeId: 'fantasy',
      length: 'one-shot',
      ageRange: ONESHOT.meta.ageRange,
      hook: 'Walk from the village to the cave and find the lost cheese.',
      source: 'family',
      status: 'approved',
      playthroughs: [],
    });
    const raw = JSON.stringify(view);
    expect(raw).not.toContain('dmOnly');
    expect(raw).not.toContain('The cheese is in the cave');
  });

  it('only approved campaigns start: a draft is 409, another family’s or an unknown one 404', async () => {
    const me = await parent('start@example.com');
    const other = await parent('start-other@example.com');
    const draft = await addCampaign('Draft To Start', { familyId: me.familyId, status: 'draft' });
    const libraryDraft = await addCampaign('Library Draft Two', { status: 'draft' });
    const archived = await addCampaign('Archived', { familyId: me.familyId, status: 'archived' });
    const theirs = await addCampaign('Theirs', { familyId: other.familyId });

    const refused = await start(me.cookie, draft);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'not_approved' });
    for (const id of [libraryDraft, archived, theirs, '00000000-0000-4000-8000-000000000000'])
      expect((await start(me.cookie, id)).status).toBe(404);
    expect((await start(me.cookie, 'not-a-uuid')).status).toBe(400);
    expect((await start('', theirs)).status).toBe(401);
    // Nothing was started, and no version got frozen.
    const rows = await database.db.select().from(playthroughs).where(eq(playthroughs.familyId, me.familyId)); // prettier-ignore
    expect(rows).toEqual([]);
    const versions = await database.db.select().from(campaignVersions).where(eq(campaignVersions.campaignId, draft)); // prettier-ignore
    expect(versions.map((v) => v.frozen)).toEqual([false]);
  });

  it('a started playthrough freezes its version and keeps it when a newer one arrives', async () => {
    const me = await parent('freeze@example.com');
    const other = await parent('freeze-other@example.com');
    const id = await addCampaign('Frozen Quest', { familyId: me.familyId });

    const res = await start(me.cookie, id);
    expect(res.status).toBe(201);
    const { playthroughId: first } = (await res.json()) as StartedPlaythrough;
    expect(await versionOf(first)).toEqual({ version: 1, frozen: true });
    const [row] = await database.db.select().from(playthroughs).where(eq(playthroughs.id, first));
    expect(row).toMatchObject({ familyId: me.familyId, status: 'active', chapterId: expect.any(String), locationId: expect.any(String) }); // prettier-ignore

    // No heroes or state until the table seats them (DECISIONS 76); a second tap reuses it.
    expect(await database.db.select().from(heroes).where(eq(heroes.playthroughId, first))).toEqual([]); // prettier-ignore
    expect(await database.db.select().from(gameState).where(eq(gameState.playthroughId, first))).toEqual([]); // prettier-ignore
    expect(await start(me.cookie, id).then((r) => r.json())).toEqual({ playthroughId: first });

    // A newer version: the running playthrough stays on v1, a new one takes v2.
    await addVersion(id, 2, 'Frozen Quest Two');
    const { playthroughId: second } = (await (await start(me.cookie, id)).json()) as StartedPlaythrough; // prettier-ignore
    expect(await versionOf(first)).toEqual({ version: 1, frozen: true });
    expect(await versionOf(second)).toEqual({ version: 2, frozen: true });

    const card = (await library(me.cookie)).campaigns.find((c) => c.id === id)!;
    expect(card.title).toBe('Frozen Quest Two');
    expect(card.status).toBe('in-progress');
    expect(card.playthroughs.map((p) => p.id)).toEqual([second, first]);
    // A library campaign started by one family is in progress only for that family.
    const shared = (await library(me.cookie)).campaigns.find((c) => c.title === 'Test Trail')!;
    expect((await start(me.cookie, shared.id)).status).toBe(201);
    expect((await library(me.cookie)).campaigns.find((c) => c.id === shared.id)!.status).toBe('in-progress'); // prettier-ignore
    const theirs = (await library(other.cookie)).campaigns.find((c) => c.id === shared.id)!;
    expect(theirs).toMatchObject({ status: 'approved', playthroughs: [] });
  });

  it('lists Dragonfall Keep, seeded at start-up, as an approved library campaign any family can start', async () => {
    await seedLibraryContent(database.db);
    const me = await parent('dragonfall@example.com');
    const card = (await library(me.cookie)).campaigns.find((c) => c.title === 'Dragonfall Keep')!;
    expect(card).toMatchObject({ themeId: 'fantasy', length: 'full', source: 'library', status: 'approved', playthroughs: [] }); // prettier-ignore
    expect(JSON.stringify(card)).not.toMatch(/dmOnly|Malgrim|Collar/);
    expect((await start(me.cookie, card.id)).status).toBe(201);
  });
});
