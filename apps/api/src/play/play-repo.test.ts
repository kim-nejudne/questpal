import { seededRng, type Command, type GameEvent, type GameState } from '@questpal/rules';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../db/database.js';
import {
  campaigns,
  campaignVersions,
  events,
  families,
  gameState,
  guestSessions,
  heroes,
  heroItems,
  playthroughs,
  tables,
  turns,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { appendTableEvents, PlayRepository } from './play.repository.js';
import { TableHub } from './table-hub.js';
import { seedTestOneShot } from './seed.js';

let database: Database;
let repo: PlayRepository;
let versionId: string;

beforeAll(async () => {
  database = await testDatabase();
  repo = new PlayRepository(database.db, new TableHub());
  versionId = await seedTestOneShot(database.db); // already seeded by testDatabase: returns its id
});
afterAll(() => database.close());

const start = (guestSessionId?: string) =>
  repo.create({
    campaignVersionId: versionId,
    ageGroup: '6-8',
    guestSessionId,
    heroes: [
      { name: 'Pip', archetype: 'protector' },
      { name: 'Robin', archetype: 'trickster', isCompanion: true },
    ],
  });

/** Applies a command that must succeed and returns its events. */
async function must(id: string, command: Command, rng = seededRng(1)): Promise<GameEvent[]> {
  const result = await repo.apply(id, command, rng);
  if ('rejected' in result) throw new Error(`${command.type} rejected: ${result.rejected}`);
  return result.events;
}

const rollId = (evs: GameEvent[]) =>
  (evs.find((e) => e.type === 'rolled') as { rollId: string }).rollId;

const seqs = async (id: string) =>
  (
    await database.db
      .select({ seq: events.seq })
      .from(events)
      .where(eq(events.playthroughId, id))
      .orderBy(events.seq)
  ).map((r) => r.seq);

describe('the test one-shot seed', () => {
  it('is an approved library campaign, and seeding again adds nothing', async () => {
    expect(await seedTestOneShot(database.db)).toBe(versionId);
    const rows = await database.db
      .select()
      .from(campaigns)
      .where(eq(campaigns.slug, 'test-oneshot'));
    expect(rows).toEqual([
      expect.objectContaining({ familyId: null, title: 'Test Trail', status: 'approved' }),
    ]);
    expect(
      await database.db
        .select({ n: sql`count(*)::int` })
        .from(campaignVersions)
        .where(eq(campaignVersions.campaignId, rows[0]!.id)),
    ).toEqual([{ n: 1 }]);
  });
});

describe('PlayRepository', () => {
  it('starts a playthrough: version frozen, heroes and items written, snapshot at seq 1', async () => {
    const id = await start();
    const { state, eventSeq } = await repo.load(id);
    expect(eventSeq).toBe(1);
    expect(state.locationId).toBe('village');
    expect(state.campaign.meta.id).toBe('test-oneshot');

    const [version] = await database.db
      .select({ frozen: campaignVersions.frozen })
      .from(campaignVersions)
      .where(eq(campaignVersions.id, versionId));
    expect(version!.frozen).toBe(true);

    const rows = await database.db.select().from(heroes).where(eq(heroes.playthroughId, id));
    expect(rows.map((h) => [h.id, h.name, h.isCompanion, h.hpNow])).toEqual(
      expect.arrayContaining(state.heroes.map((h) => [h.id, h.name, h.name === 'Robin', h.hp])),
    );
    const items = await database.db
      .select()
      .from(heroItems)
      .where(eq(heroItems.heroId, rows[0]!.id));
    expect(items).toEqual([{ heroId: rows[0]!.id, itemId: 'potion', qty: 1 }]);
  });

  it("refuses a draft campaign or another family's, and freezes nothing", async () => {
    const familyA = '00000000-0000-4000-8000-00000000000a';
    await database.db.insert(families).values({ id: familyA, name: 'Family A' });
    const [{ json }] = (await database.db
      .select({ json: campaignVersions.json })
      .from(campaignVersions)
      .where(eq(campaignVersions.id, versionId))) as [{ json: unknown }];
    const campaign = async (status: 'draft' | 'approved', familyId: string | null) => {
      const [c] = await database.db
        .insert(campaigns)
        .values({ familyId, title: 'Other', themeId: 'fantasy', status })
        .returning({ id: campaigns.id });
      const [v] = await database.db
        .insert(campaignVersions)
        .values({ campaignId: c!.id, version: 1, json })
        .returning({ id: campaignVersions.id });
      return v!.id;
    };
    const tryStart = (campaignVersionId: string, familyId?: string) =>
      repo.create({
        campaignVersionId,
        familyId,
        ageGroup: '9-10',
        heroes: [{ name: 'Pip', archetype: 'protector' }],
      });
    const draft = await campaign('draft', null);
    const familys = await campaign('approved', familyA);

    await expect(tryStart(draft)).rejects.toThrow('campaign not available');
    await expect(tryStart(familys)).rejects.toThrow('campaign not available');
    await expect(tryStart(familys, '00000000-0000-4000-8000-00000000000b')).rejects.toThrow(
      'campaign not available',
    );
    const frozen = await database.db
      .select({ frozen: campaignVersions.frozen })
      .from(campaignVersions)
      .where(inArray(campaignVersions.id, [draft, familys]));
    expect(frozen.every((r) => !r.frozen)).toBe(true);
    expect(await tryStart(familys, familyA)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('append and rebuild agree through checks, travel, a fight and the chapter end', async () => {
    const id = await start();
    const rng = seededRng(42);
    const [pip, robin] = (await repo.load(id)).state.heroes.map((h) => h.id) as [string, string];

    await must(id, { type: 'begin_round' }, rng);
    await must(
      id,
      {
        type: 'request_check',
        heroIds: [pip],
        stat: 'quick',
        difficulty: 'normal',
        reason: 'jump',
      },
      rng,
    );
    const rolled = await must(id, { type: 'roll', heroId: pip }, rng);
    await must(id, { type: 'resolve_check', heroId: pip, rollId: rollId(rolled) }, rng);
    await must(id, { type: 'give_item', heroId: robin, itemId: 'potion' }, rng);
    await must(id, { type: 'change_gold', heroId: pip, delta: 3, reason: 'found coins' }, rng);
    await must(id, { type: 'move_party', locationId: 'cave' }, rng);
    await must(id, { type: 'start_combat', encounterId: 'e1' }, rng);

    // Fight until it ends: heroes attack the first monster standing, monsters hit the first hero up.
    let state: GameState = (await repo.load(id)).state;
    for (let step = 0; state.combat && step < 60; step++) {
      const c = state.combat;
      const actor = c.order[c.turn]!;
      const hero = state.heroes.find((h) => h.id === actor);
      if (hero) {
        const evs = await must(id, { type: 'roll', heroId: hero.id }, rng);
        const target = c.monsters.find((m) => m.status === 'active')!.id;
        await must(
          id,
          {
            type: 'resolve_attack',
            heroId: hero.id,
            targetId: target,
            stat: 'strong',
            rollId: rollId(evs),
          },
          rng,
        );
      } else {
        const up = state.heroes.find((h) => h.hp > 0)!;
        await must(id, { type: 'monster_attack', monsterId: actor, targetHeroId: up.id }, rng);
      }
      state = (await repo.load(id)).state;
      if (state.combat && !state.combat.monsters.some((m) => m.status === 'active'))
        await must(id, { type: 'end_combat', outcome: 'won' }, rng);
      state = (await repo.load(id)).state;
    }
    expect(state.combat).toBeNull();
    await must(id, { type: 'complete_chapter', chapterId: 'ch1' }, rng);

    const { state: snap, eventSeq } = await repo.load(id);
    expect(snap.finished).toBe(true);
    expect(await repo.rebuild(id)).toEqual(snap);
    expect(await seqs(id)).toEqual(Array.from({ length: eventSeq }, (_, i) => i + 1));

    // The read models follow the snapshot.
    const [pt] = await database.db.select().from(playthroughs).where(eq(playthroughs.id, id));
    expect(pt).toMatchObject({ locationId: 'cave', status: 'finished' });
    const heroRows = await database.db.select().from(heroes).where(eq(heroes.playthroughId, id));
    for (const h of snap.heroes)
      expect(heroRows.find((r) => r.id === h.id)).toMatchObject({
        level: 2,
        hpNow: h.hp,
        hpMax: h.hpMax,
        gold: h.gold,
        knockedOut: h.hp === 0,
      });
    const robinItems = await database.db
      .select()
      .from(heroItems)
      .where(eq(heroItems.heroId, robin));
    expect(robinItems).toEqual(
      snap.heroes.find((h) => h.id === robin)!.items.includes('potion')
        ? [expect.objectContaining({ itemId: 'potion' })]
        : [],
    );
  });

  it('stores each engine event with its player visibility after a DM-only command row', async () => {
    const id = await start();
    const [pip] = (await repo.load(id)).state.heroes.map((h) => h.id) as [string];
    await must(id, { type: 'change_gold', heroId: pip, delta: 2, reason: 'a gift' });
    const rows = await database.db
      .select({ seq: events.seq, type: events.type, visibility: events.visibility })
      .from(events)
      .where(eq(events.playthroughId, id))
      .orderBy(events.seq);
    expect(rows).toEqual([
      { seq: 1, type: 'game_started', visibility: 'dm' },
      { seq: 2, type: 'command', visibility: 'dm' },
      { seq: 3, type: 'gold_changed', visibility: 'public' },
    ]);
  });

  it('a rejected command writes nothing', async () => {
    const id = await start();
    const [pip] = (await repo.load(id)).state.heroes.map((h) => h.id) as [string];
    const before = await repo.load(id);
    const result = await repo.apply(
      id,
      { type: 'change_gold', heroId: pip, delta: 1000, reason: 'magic gold' },
      seededRng(1),
    );
    expect(result).toMatchObject({ rejected: 'over_chapter_gold_budget' });
    expect(await repo.load(id)).toEqual(before);
    expect(await seqs(id)).toEqual([1]);
  });

  it('concurrent appends keep sequence order with no gaps, and rebuild still agrees', async () => {
    const id = await start();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => repo.apply(id, { type: 'begin_round' }, seededRng(1))),
    );
    // Each append wrote a command row and a round_begun row.
    expect(results.map((r) => r.eventSeq).sort((a, b) => a! - b!)).toEqual(
      Array.from({ length: 20 }, (_, i) => 3 + 2 * i),
    );
    const { state, eventSeq } = await repo.load(id);
    expect(state.round).toBe(20);
    expect(eventSeq).toBe(41);
    expect(await seqs(id)).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));
    const rounds = await database.db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.type, 'round_begun'), eq(events.playthroughId, id)))
      .orderBy(events.seq);
    expect(rounds.map((r) => (r.payload as { round: number }).round)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(await repo.rebuild(id)).toEqual(state);
  });

  it('table rows interleave with the engine’s: seqs stay gap-free, rebuild agrees, the DM never sees them as device events', async () => {
    const id = await start();
    const rng = seededRng(7);
    const pip = (await repo.load(id)).state.heroes[0]!.id;
    const [t] = await database.db
      .insert(tables)
      .values({ playthroughId: id, code: 'TEST', joinTokenHash: 'x', sessionNo: 1 })
      .returning({ id: tables.id });
    const seat = (seatNo: number) =>
      database.db.transaction(
        (tx) =>
        appendTableEvents(tx, id, t!.id, [{ type: 'seat_joined', visibility: 'public', payload: { seatNo, heroId: pip, name: 'Pip' } }]), // prettier-ignore
      );

    await must(id, { type: 'begin_round' }, rng);
    await seat(1);
    await must(id, { type: 'request_check', heroIds: [pip], stat: 'quick', difficulty: 'normal', reason: 'jump' }, rng); // prettier-ignore
    const rolled = await must(id, { type: 'roll', heroId: pip }, rng);
    await seat(2); // after a device command: the DM must still see only the roll's events
    await must(id, { type: 'resolve_check', heroId: pip, rollId: rollId(rolled) }, rng);

    const { state } = await repo.load(id);
    const all = await seqs(id);
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
    expect(await repo.rebuild(id)).toEqual(state);
    const seen = await repo.deviceEvents(id);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.map((e) => e.type)).not.toContain('seat_joined');
    // Ids follow seqs, so a stream reading by id sees the log in order.
    const rows = await database.db
      .select({ id: events.id, seq: events.seq })
      .from(events)
      .where(eq(events.playthroughId, id))
      .orderBy(events.seq);
    expect(rows.map((r) => r.id)).toEqual([...rows.map((r) => r.id)].sort((a, b) => a - b));
  });

  it('the log refuses a second event at the same seq', async () => {
    const id = await start();
    await expect(
      database.db
        .insert(events)
        .values({ playthroughId: id, seq: 1, type: 'x', payload: {}, visibility: 'dm' }),
    ).rejects.toThrow();
  });

  it('deleting a playthrough removes its heroes, items, events, turns and snapshot', async () => {
    const id = await start();
    const [pip] = (await repo.load(id)).state.heroes.map((h) => h.id) as [string];
    await must(id, { type: 'begin_round' });
    await database.db
      .insert(turns)
      .values({ playthroughId: id, roundNo: 1, mode: 'story', actions: [], narration: 'Hi.' });

    await database.db.delete(playthroughs).where(eq(playthroughs.id, id));

    const count = async (table: typeof heroes | typeof events | typeof turns | typeof gameState) =>
      (
        await database.db
          .select({ n: sql`count(*)::int` })
          .from(table)
          .where(eq(table.playthroughId, id))
      )[0]!.n;
    expect(await count(heroes)).toBe(0);
    expect(await count(events)).toBe(0);
    expect(await count(turns)).toBe(0);
    expect(await count(gameState)).toBe(0);
    expect(await database.db.select().from(heroItems).where(eq(heroItems.heroId, pip))).toEqual([]);
  });

  it('deleting a guest session removes its playthrough (the 30-day clean-up, C3)', async () => {
    const [guest] = await database.db
      .insert(guestSessions)
      .values({ oneShotId: 'test-oneshot', ageGroup: '6-8' })
      .returning({ id: guestSessions.id });
    const id = await start(guest!.id);
    await database.db.delete(guestSessions).where(eq(guestSessions.id, guest!.id));
    expect(await database.db.select().from(playthroughs).where(eq(playthroughs.id, id))).toEqual(
      [],
    );
    expect(await database.db.select().from(heroes).where(eq(heroes.playthroughId, id))).toEqual([]);
  });
});
