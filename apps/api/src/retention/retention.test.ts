import { MODELS } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../db/database.js';
import {
  dailyRollups,
  events,
  gameState,
  guestSessions,
  heroes,
  ipSalts,
  llmCalls,
  playthroughs,
  safetyFlags,
  turns,
} from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { seedTestOneShot } from '../play/seed.js';
import { RetentionService } from './retention.service.js';

const now = new Date('2027-03-10T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

describe('retention', () => {
  let database: Database;
  beforeAll(async () => {
    database = await testDatabase();
  });
  afterAll(() => database.close());

  it("deletes a 31-day-old session's text, keeps its rollup, and keeps only today's salt", async () => {
    const db = database.db;
    const versionId = await seedTestOneShot(db);
    const session = async (
      age: number,
      values: Partial<typeof guestSessions.$inferInsert> = {},
    ) => {
      const [g] = await db.insert(guestSessions).values({ oneShotId: 'x', ageGroup: '9-10', createdAt: daysAgo(age), lastActiveAt: daysAgo(age), ...values }).returning(); // prettier-ignore
      const [p] = await db.insert(playthroughs).values({ campaignVersionId: versionId, guestSessionId: g!.id, chapterId: 'c', locationId: 'l', rollingSummary: 'The hero met a fox.' }).returning(); // prettier-ignore
      const [t] = await db.insert(turns).values({ playthroughId: p!.id, roundNo: 1, mode: 'free', actions: [{ text: 'I pet the fox' }], narration: 'The fox purrs.' }).returning(); // prettier-ignore
      await db.insert(heroes).values({ playthroughId: p!.id, archetype: 'protector', name: 'Mia', level: 1, stats: { strong: 3, quick: 1, clever: 0 }, hpMax: 12, hpNow: 12, defense: 11, gold: 0, tokens: 0, moveUses: [], knockedOut: false }); // prettier-ignore
      await db.insert(events).values({ playthroughId: p!.id, seq: 1, type: 'game_started', payload: { heroName: 'Mia' }, visibility: 'dm' }); // prettier-ignore
      await db.insert(gameState).values({ playthroughId: p!.id, state: { heroes: [{ name: 'Mia' }] }, eventSeq: 1 }); // prettier-ignore
      await db.insert(safetyFlags).values({ guestSessionId: g!.id, turnId: t!.id, kind: 'input', verdict: 'off-topic', createdAt: daysAgo(age) }); // prettier-ignore
      await db.insert(llmCalls).values({ turnId: t!.id, category: 'demo', purpose: 'dm', model: MODELS.sonnet, inputTokens: 100, outputTokens: 20, costUsd: 0.01, toolCalls: [{ name: 'end_turn', input: { narration: 'The fox purrs.' } }], createdAt: daysAgo(age) }); // prettier-ignore
      return { session: g!.id, playthrough: p!.id, turn: t!.id };
    };
    const service = new RetentionService(db, () => daysAgo(31));
    // 31 days ago the old session was played and the hourly job rolled its day up.
    const old = await session(31, { status: 'ended' });
    await service.run();
    const recent = await session(28);
    await db.insert(ipSalts).values([
      { day: '2027-03-09', salt: 'yesterday' },
      { day: '2027-03-10', salt: 'today' },
    ]);

    await new RetentionService(db, () => now).run();

    // The old session's text is gone: session, playthrough (and its summary), turn, flag, tool calls.
    expect(await db.select().from(guestSessions).where(eq(guestSessions.id, old.session))).toEqual([]); // prettier-ignore
    expect(await db.select().from(playthroughs).where(eq(playthroughs.id, old.playthrough))).toEqual([]); // prettier-ignore
    expect(await db.select().from(turns).where(eq(turns.id, old.turn))).toEqual([]);
    for (const table of [heroes, events, gameState])
      expect(await db.select().from(table).where(eq(table.playthroughId, old.playthrough))).toEqual([]); // prettier-ignore
    expect(await db.select().from(safetyFlags).where(eq(safetyFlags.turnId, old.turn))).toEqual([]); // prettier-ignore
    const [oldCall] = await db.select().from(llmCalls).where(eq(llmCalls.turnId, old.turn));
    expect(oldCall).toMatchObject({ toolCalls: null, costUsd: 0.01, inputTokens: 100 });

    // Its rollup stays, with the counts taken while the day was whole.
    const [oldDay] = await db.select().from(dailyRollups).where(eq(dailyRollups.day, '2027-02-07')); // prettier-ignore
    expect(oldDay).toEqual({ day: '2027-02-07', category: 'demo', calls: 1, tokens: 120, costUsd: 0.01, demoSessions: 1, completions: 1, flags: 1 }); // prettier-ignore

    // The 28-day-old session is untouched.
    expect(await db.select().from(turns).where(eq(turns.id, recent.turn))).toHaveLength(1);
    const [recentCall] = await db.select().from(llmCalls).where(eq(llmCalls.turnId, recent.turn));
    expect(recentCall!.toolCalls).not.toBeNull();
    expect(await db.select().from(heroes).where(eq(heroes.playthroughId, recent.playthrough))).toHaveLength(1); // prettier-ignore

    // Only today's salt remains.
    expect(await db.select({ day: ipSalts.day }).from(ipSalts)).toEqual([{ day: '2027-03-10' }]);
  });

  it('rolling up again is idempotent, and spend rolls up per category', async () => {
    const db = database.db;
    await db.insert(llmCalls).values([
      { category: 'family', purpose: 'dm', model: MODELS.sonnet, inputTokens: 5, cacheReadTokens: 5, costUsd: 0.5, createdAt: daysAgo(1) }, // prettier-ignore
      { category: 'family', purpose: 'dm', model: MODELS.sonnet, outputTokens: 10, costUsd: 0.25, createdAt: daysAgo(1) }, // prettier-ignore
    ]);
    const service = new RetentionService(db, () => now);
    await service.run();
    await service.run();
    const rows = await db.select().from(dailyRollups).where(eq(dailyRollups.day, '2027-03-09'));
    expect(rows).toEqual([{ day: '2027-03-09', category: 'family', calls: 2, tokens: 20, costUsd: 0.75, demoSessions: 0, completions: 0, flags: 0 }]); // prettier-ignore
  });
});
