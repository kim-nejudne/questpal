import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  AdminInvite,
  KidProfile,
  PlaythroughTranscript,
  TranscriptList,
} from '@questpal/shared';
import { count, eq, inArray } from 'drizzle-orm';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import {
  campaigns,
  campaignVersions,
  events,
  families,
  familyMembers,
  gameState,
  generationRuns,
  heroes,
  heroItems,
  invites,
  kidProfiles,
  llmCalls,
  memoryFacts,
  parentSettings,
  playthroughs,
  safetyFlags,
  seats,
  session,
  sessionRecaps,
  tables,
  turns,
  user,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import type { AuthConfig } from '../auth/auth.js';
import { createAdminLink } from '../auth/setup-link.js';

const config: AuthConfig = {
  secret: 'test-better-auth-secret-at-least-32-chars',
  webOrigin: 'http://localhost:3000',
};
const PASSWORD = 'correct horse battery';
const ONESHOT = JSON.parse(
  readFileSync(new URL('../../../../packages/shared/fixtures/test-oneshot.json', import.meta.url), 'utf8'), // prettier-ignore
) as Record<string, unknown>;
const VECTOR = Array.from({ length: 512 }, (_, i) => (i % 7) / 7);

describe('transcripts, export and hard delete', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let admin: string;
  let libraryVersion: string;
  let seq = 0;

  const call = (path: string, cookie: string, method = 'GET', body?: unknown) =>
    fetch(`${base}/api/${path}`, {
      method,
      headers: {
        origin: config.webOrigin,
        'x-forwarded-for': `10.7.0.${++seq % 250}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        cookie,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const del = (path: string, cookie: string, body: unknown = {}) =>
    call(path, cookie, 'DELETE', body);
  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

  /** A new family's parent, signed in. */
  const parent = async () => {
    const email = `parent${++seq}@example.com`;
    const { url } = (await (await call('admin/invites', admin, 'POST', {})).json()) as AdminInvite;
    const token = url.split('/invite/')[1]!;
    await call('invites/redeem', '', 'POST', { token, email, password: PASSWORD });
    const cookie = cookieOf(await call('auth/sign-in/email', '', 'POST', { email, password: PASSWORD })); // prettier-ignore
    const [m] = await database.db
      .select({ familyId: familyMembers.familyId, userId: familyMembers.userId })
      .from(familyMembers)
      .innerJoin(user, eq(user.id, familyMembers.userId))
      .where(eq(user.email, email));
    const kid = async (nickname: string) =>
      (await (await call('family/kids', cookie, 'POST', { nickname, ageGroup: '6-8', avatarId: 'mage' })).json()) as KidProfile; // prettier-ignore
    return { cookie, familyId: m!.familyId, userId: m!.userId, kid };
  };

  /** A campaign of the family's own (approved), as the generation pipeline would leave it. */
  const ownCampaign = async (familyId: string) => {
    const [c] = await database.db
      .insert(campaigns)
      .values({ familyId, title: 'Our Own Trail', themeId: 'fantasy', status: 'approved' })
      .returning();
    const [v] = await database.db
      .insert(campaignVersions)
      .values({ campaignId: c!.id, version: 1, json: ONESHOT, frozen: true })
      .returning();
    await database.db
      .insert(generationRuns)
      .values({ familyId, category: 'family', campaignVersionId: v!.id, inputs: { idea: 'a lost bell' }, status: 'stored' }); // prettier-ignore
    return { campaignId: c!.id, versionId: v!.id };
  };

  /** A played playthrough: a hero per kid with items, an ended session with a seat, the log, a turn and its DM call, a recap, a fact and a flag. */
  const played = async (
    familyId: string,
    versionId: string,
    kids: string[],
    tableStatus: 'ended' | 'playing' = 'ended',
  ) => {
    // prettier-ignore
    const [p] = await database.db
      .insert(playthroughs)
      .values({ campaignVersionId: versionId, familyId, chapterId: 'c1', locationId: 'l1' })
      .returning();
    const id = p!.id;
    const party = [];
    for (const [i, kidProfileId] of kids.entries()) {
      const [h] = await database.db
        .insert(heroes)
        .values({
          playthroughId: id,
          kidProfileId,
          archetype: 'sharpshooter',
          name: `Wren${i}`,
          seatNo: i + 1,
          level: 2,
          stats: { strong: 0, quick: 3, clever: 1 },
          hpMax: 12,
          hpNow: 9,
          defense: 13,
          gold: 5,
          tokens: 1,
          moveUses: [],
          knockedOut: false,
        })
        .returning();
      await database.db.insert(heroItems).values({ heroId: h!.id, itemId: 'potion', qty: 2 });
      party.push(h!);
    }
    await database.db.insert(gameState).values({ playthroughId: id, state: {}, eventSeq: 1 });
    const [t] = await database.db
      .insert(tables)
      .values({
        playthroughId: id,
        code: `T${++seq}`,
        joinTokenHash: `j${seq}`,
        sessionNo: 1,
        status: tableStatus,
        startedAt: new Date('2026-12-05T17:00:00Z'),
      }) // prettier-ignore
      .returning();
    await database.db
      .insert(seats)
      .values({ tableId: t!.id, seatNo: 1, heroId: party[0]?.id, tokenHash: `s${++seq}`, expiresAt: new Date('2099-01-01') }); // prettier-ignore
    await database.db
      .insert(events)
      .values({ playthroughId: id, tableId: t!.id, seq: 1, type: 'dm_reply', payload: { text: 'Hi' }, visibility: 'public' }); // prettier-ignore
    const [turn] = await database.db
      .insert(turns)
      .values({
        playthroughId: id,
        tableId: t!.id,
        roundNo: 1,
        mode: 'party',
        actions: party.map((h) => ({ heroId: h.id, text: 'I open the gate.' })),
        narration: 'The gate creaks open.',
        choices: [],
      }) // prettier-ignore
      .returning();
    await database.db
      .insert(llmCalls)
      .values({ turnId: turn!.id, category: 'family', purpose: 'dm', model: 'claude-sonnet-5-5', costUsd: 0.01, toolCalls: [{ name: 'narrate', input: { text: 'Wren0 opens it' } }] }); // prettier-ignore
    await database.db
      .insert(sessionRecaps)
      .values({ playthroughId: id, sessionNo: 1, kidRecap: 'You opened the gate!', parentLog: 'SESSION 1 — 2026-12-05\nChapter: 1', embedding: VECTOR }); // prettier-ignore
    await database.db
      .insert(memoryFacts)
      .values({ playthroughId: id, kind: 'promise', text: 'Wren0 promised to return the bell', entityIds: [], sessionNo: 1, embedding: VECTOR }); // prettier-ignore
    await database.db
      .insert(safetyFlags)
      .values({ playthroughId: id, kind: 'input', verdict: 'personal-info', details: { stage: 'classifier', heroId: party[0]?.id } }); // prettier-ignore
    return { id, turnId: turn!.id, tableId: t!.id, heroIds: party.map((h) => h.id) };
  };

  /** Rows anywhere that still belong to these playthroughs (every table §6's cascade names). */
  const leftovers = async (ids: string[]) => {
    const db = database.db;
    const n = async (q: Promise<{ n: number }[]>) => (await q)[0]!.n;
    const heroIds = db.select({ id: heroes.id }).from(heroes).where(inArray(heroes.playthroughId, ids)); // prettier-ignore
    const tableIds = db.select({ id: tables.id }).from(tables).where(inArray(tables.playthroughId, ids)); // prettier-ignore
    return {
      playthroughs: await n(db.select({ n: count() }).from(playthroughs).where(inArray(playthroughs.id, ids))), // prettier-ignore
      heroes: await n(db.select({ n: count() }).from(heroes).where(inArray(heroes.playthroughId, ids))), // prettier-ignore
      heroItems: await n(db.select({ n: count() }).from(heroItems).where(inArray(heroItems.heroId, heroIds))), // prettier-ignore
      tables: await n(db.select({ n: count() }).from(tables).where(inArray(tables.playthroughId, ids))), // prettier-ignore
      seats: await n(db.select({ n: count() }).from(seats).where(inArray(seats.tableId, tableIds))), // prettier-ignore
      gameState: await n(db.select({ n: count() }).from(gameState).where(inArray(gameState.playthroughId, ids))), // prettier-ignore
      events: await n(db.select({ n: count() }).from(events).where(inArray(events.playthroughId, ids))), // prettier-ignore
      turns: await n(db.select({ n: count() }).from(turns).where(inArray(turns.playthroughId, ids))), // prettier-ignore
      recaps: await n(db.select({ n: count() }).from(sessionRecaps).where(inArray(sessionRecaps.playthroughId, ids))), // prettier-ignore
      facts: await n(db.select({ n: count() }).from(memoryFacts).where(inArray(memoryFacts.playthroughId, ids))), // prettier-ignore
      flags: await n(db.select({ n: count() }).from(safetyFlags).where(inArray(safetyFlags.playthroughId, ids))), // prettier-ignore
    };
  };
  const NONE = { playthroughs: 0, heroes: 0, heroItems: 0, tables: 0, seats: 0, gameState: 0, events: 0, turns: 0, recaps: 0, facts: 0, flags: 0 }; // prettier-ignore
  const ONE = { playthroughs: 1, heroes: 1, heroItems: 1, tables: 1, seats: 1, gameState: 1, events: 1, turns: 1, recaps: 1, facts: 1, flags: 1 }; // prettier-ignore
  const toolCalls = async (turnId: string) =>
    (await database.db.select().from(llmCalls).where(eq(llmCalls.turnId, turnId)))[0];

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false, auth: config });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const link = await createAdminLink(database.db, config, 'kim@example.com');
    await call('auth/reset-password', '', 'POST', { token: link.split('#')[1], newPassword: PASSWORD }); // prettier-ignore
    admin = cookieOf(await call('auth/sign-in/email', '', 'POST', { email: 'kim@example.com', password: PASSWORD })); // prettier-ignore
    const [c] = await database.db
      .insert(campaigns)
      .values({
        slug: 'delete-test-library',
        title: 'Test Trail',
        themeId: 'fantasy',
        status: 'approved',
      }) // prettier-ignore
      .returning();
    const [v] = await database.db
      .insert(campaignVersions)
      .values({ campaignId: c!.id, version: 1, json: ONESHOT, frozen: true })
      .returning();
    libraryVersion = v!.id;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('transcripts', () => {
    it('lists the family’s playthroughs with heroes, sessions and flags, and nothing of another family', async () => {
      const a = await parent();
      const b = await parent();
      const pip = await a.kid('Pip');
      const p = await played(a.familyId, libraryVersion, [pip.id]);
      await played(b.familyId, libraryVersion, [(await b.kid('Bo')).id]);

      expect((await call('family/transcripts', '')).status).toBe(401);
      const res = await call('family/transcripts', a.cookie);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const { playthroughs: list } = (await res.json()) as TranscriptList;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        id: p.id,
        title: 'Test Trail',
        themeId: 'fantasy',
        status: 'active',
        sessionCount: 1,
        flagCount: 1,
        heroes: [{ name: 'Wren0', className: 'Ranger', kid: 'Pip', level: 2, hpNow: 9, hpMax: 12, gold: 5, tokens: 1, items: [{ name: 'Healing potion', qty: 2 }] }], // prettier-ignore
      });
      // Another family's playthrough is not found, by id or by export.
      expect((await call(`family/transcripts/${p.id}`, b.cookie)).status).toBe(404);
      expect((await call(`family/transcripts/${p.id}/export/json`, b.cookie)).status).toBe(404);
    });

    it('shows each session with its recaps and transcript, and flags as codes', async () => {
      const a = await parent();
      const p = await played(a.familyId, libraryVersion, [(await a.kid('Pip')).id]);
      const t = (await (await call(`family/transcripts/${p.id}`, a.cookie)).json()) as PlaythroughTranscript; // prettier-ignore
      expect(t.sessions).toEqual([
        {
          sessionNo: 1,
          startedAt: '2026-12-05T17:00:00.000Z',
          endedAt: null,
          kidRecap: 'You opened the gate!',
          parentLog: 'SESSION 1 — 2026-12-05\nChapter: 1',
          turns: [{ round: 1, actions: [{ hero: 'Wren0', text: 'I open the gate.' }], narration: 'The gate creaks open.' }], // prettier-ignore
        },
      ]);
      expect(t.flags).toEqual([{ kind: 'input', verdict: 'personal-info', hero: 'Wren0', at: expect.any(String) }]); // prettier-ignore
    });

    it('exports Binder-template Markdown or JSON, once a minute per family', async () => {
      const a = await parent();
      const p = await played(a.familyId, libraryVersion, [(await a.kid('Pip')).id]);
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-07T09:00:00Z') });

      const md = await call(`family/transcripts/${p.id}/export/md`, a.cookie);
      expect(md.status).toBe(200);
      expect(md.headers.get('content-type')).toMatch(/^text\/markdown/);
      expect(md.headers.get('content-disposition')).toBe('attachment; filename="questpal-test-trail-2026-12-07.md"'); // prettier-ignore
      const text = await md.text();
      expect(text).toContain('# Test Trail — Session log');
      expect(text).toContain('### Session 1 — 2026-12-05\n\n```\nSESSION 1 — 2026-12-05\nChapter: 1\n```'); // prettier-ignore

      vi.setSystemTime(new Date('2026-12-07T09:00:59Z'));
      const again = await call(`family/transcripts/${p.id}/export/json`, a.cookie);
      expect(again.status).toBe(429);
      expect(await again.json()).toEqual({ error: 'export_limit', retryAfterS: 1 });
      // Another family has its own minute.
      const b = await parent();
      expect((await call(`family/transcripts/${p.id}/export/md`, b.cookie)).status).toBe(404);

      vi.setSystemTime(new Date('2026-12-07T09:01:00Z'));
      const json = await call(`family/transcripts/${p.id}/export/json`, a.cookie);
      expect(json.status).toBe(200);
      expect(((await json.json()) as PlaythroughTranscript).sessions[0]!.turns).toHaveLength(1);
      vi.setSystemTime(new Date('2026-12-07T09:03:00Z'));
      expect((await call(`family/transcripts/${p.id}/export/pdf`, a.cookie)).status).toBe(404);
    });
  });

  describe('hard delete', () => {
    it('a playthrough delete cascades and leaves no rows, and only that playthrough', async () => {
      const a = await parent();
      const pip = await a.kid('Pip');
      const p1 = await played(a.familyId, libraryVersion, [pip.id]);
      const p2 = await played(a.familyId, libraryVersion, [pip.id]);

      expect((await del(`family/playthroughs/${p1.id}`, a.cookie)).status).toBe(204);
      expect(await leftovers([p1.id])).toEqual(NONE);
      expect(await leftovers([p2.id])).toEqual(ONE);
      // The DM call keeps its numbers for the caps and rollups but loses its model text.
      expect(await toolCalls(p1.turnId)).toMatchObject({ toolCalls: null, costUsd: 0.01 });
      expect((await toolCalls(p2.turnId))!.toolCalls).not.toBeNull();
      expect((await del(`family/playthroughs/${p1.id}`, a.cookie)).status).toBe(404);
    });

    it('another family’s playthrough, kid or campaign is 404 and stays', async () => {
      const a = await parent();
      const b = await parent();
      const pip = await a.kid('Pip');
      const own = await ownCampaign(a.familyId);
      const p = await played(a.familyId, own.versionId, [pip.id]);

      expect((await del(`family/playthroughs/${p.id}`, b.cookie)).status).toBe(404);
      expect((await del(`family/kids/${pip.id}`, b.cookie)).status).toBe(404);
      expect((await del(`family/campaigns/${own.campaignId}`, b.cookie)).status).toBe(404);
      expect(await leftovers([p.id])).toEqual(ONE);
      expect(await database.db.select().from(kidProfiles).where(eq(kidProfiles.id, pip.id))).toHaveLength(1); // prettier-ignore
      // A library campaign isn't the family's to delete.
      const [lib] = await database.db.select().from(campaignVersions).where(eq(campaignVersions.id, libraryVersion)); // prettier-ignore
      expect((await del(`family/campaigns/${lib!.campaignId}`, a.cookie)).status).toBe(404);
    });

    it('asks for the parent PIN once one is set', async () => {
      const a = await parent();
      const p = await played(a.familyId, libraryVersion, [(await a.kid('Pip')).id]);
      expect((await call('family/pin', a.cookie, 'POST', { pin: '2468' })).status).toBe(200);

      const none = await del(`family/playthroughs/${p.id}`, a.cookie);
      expect(none.status).toBe(403);
      expect(await none.json()).toEqual({ error: 'pin_required' });
      expect((await del(`family/playthroughs/${p.id}`, a.cookie, { pin: '1111' })).status).toBe(403); // prettier-ignore
      expect((await del(`family/playthroughs/${p.id}`, a.cookie, { pin: 'abc' })).status).toBe(400); // prettier-ignore
      expect(await leftovers([p.id])).toEqual(ONE);
      expect((await del(`family/playthroughs/${p.id}`, a.cookie, { pin: '2468' })).status).toBe(204); // prettier-ignore
      expect(await leftovers([p.id])).toEqual(NONE);
    });

    it('refuses while a session is still open at the table, deleting nothing', async () => {
      const a = await parent();
      const pip = await a.kid('Pip');
      const p = await played(a.familyId, libraryVersion, [pip.id], 'playing');
      for (const path of [`family/playthroughs/${p.id}`, `family/kids/${pip.id}`, 'family']) {
        const res = await del(path, a.cookie);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: 'table_open' });
      }
      expect(await leftovers([p.id])).toEqual(ONE);
      expect((await toolCalls(p.turnId))!.toolCalls).not.toBeNull();
    });

    it('a kid delete takes every playthrough their hero played, and nothing else', async () => {
      const a = await parent();
      const pip = await a.kid('Pip');
      const bo = await a.kid('Bo');
      const shared = await played(a.familyId, libraryVersion, [pip.id, bo.id]);
      const boOnly = await played(a.familyId, libraryVersion, [bo.id]);

      expect((await del(`family/kids/${pip.id}`, a.cookie)).status).toBe(204);
      expect(await leftovers([shared.id])).toEqual(NONE);
      expect(await leftovers([boOnly.id])).toEqual(ONE);
      expect(await database.db.select().from(kidProfiles).where(eq(kidProfiles.familyId, a.familyId))).toMatchObject([{ id: bo.id }]); // prettier-ignore
      expect((await call(`family/kids/${pip.id}`, a.cookie)).status).toBe(404);
    });

    it('a campaign delete takes its versions, playthroughs and generation runs', async () => {
      const a = await parent();
      const own = await ownCampaign(a.familyId);
      const p = await played(a.familyId, own.versionId, [(await a.kid('Pip')).id]);
      const lib = await played(a.familyId, libraryVersion, [(await a.kid('Bo')).id]);

      expect((await del(`family/campaigns/${own.campaignId}`, a.cookie)).status).toBe(204);
      expect(await leftovers([p.id])).toEqual(NONE);
      expect(await leftovers([lib.id])).toEqual(ONE);
      expect(await database.db.select().from(campaigns).where(eq(campaigns.id, own.campaignId))).toEqual([]); // prettier-ignore
      expect(await database.db.select().from(campaignVersions).where(eq(campaignVersions.campaignId, own.campaignId))).toEqual([]); // prettier-ignore
      expect(await database.db.select().from(generationRuns).where(eq(generationRuns.familyId, a.familyId))).toEqual([]); // prettier-ignore
    });

    it('a family delete leaves no rows of it, signs its parents out for good, and spares other families', async () => {
      const a = await parent();
      const b = await parent();
      const own = await ownCampaign(a.familyId);
      const p1 = await played(a.familyId, own.versionId, [(await a.kid('Pip')).id]);
      const p2 = await played(a.familyId, libraryVersion, [(await a.kid('Bo')).id]);
      const pb = await played(b.familyId, libraryVersion, [(await b.kid('Cy')).id]);
      await call('family', a.cookie); // makes the settings row
      await database.db.insert(invites).values({ tokenHash: `h${++seq}`, familyId: a.familyId, expiresAt: new Date('2099-01-01') }); // prettier-ignore

      expect((await del('family', a.cookie)).status).toBe(204);
      expect(await leftovers([p1.id, p2.id])).toEqual(NONE);
      const db = database.db;
      for (const [table, rows] of [
        ['families', await db.select().from(families).where(eq(families.id, a.familyId))],
        ['members', await db.select().from(familyMembers).where(eq(familyMembers.familyId, a.familyId))], // prettier-ignore
        ['kids', await db.select().from(kidProfiles).where(eq(kidProfiles.familyId, a.familyId))],
        ['settings', await db.select().from(parentSettings).where(eq(parentSettings.familyId, a.familyId))], // prettier-ignore
        ['invites', await db.select().from(invites).where(eq(invites.familyId, a.familyId))],
        ['campaigns', await db.select().from(campaigns).where(eq(campaigns.familyId, a.familyId))],
        ['runs', await db.select().from(generationRuns).where(eq(generationRuns.familyId, a.familyId))], // prettier-ignore
        ['user', await db.select().from(user).where(eq(user.id, a.userId))],
        ['sessions', await db.select().from(session).where(eq(session.userId, a.userId))],
      ] as const)
        expect([table, rows]).toEqual([table, []]);
      expect((await call('family', a.cookie)).status).toBe(401);
      // The other family and the admin are untouched; the library campaign stays.
      expect(await leftovers([pb.id])).toEqual(ONE);
      expect((await call('family', b.cookie)).status).toBe(200);
      expect(await db.select().from(campaignVersions).where(eq(campaignVersions.id, libraryVersion))).toHaveLength(1); // prettier-ignore
      expect((await call('admin/invites', admin, 'POST', {})).status).toBe(201);
    });
  });
});
