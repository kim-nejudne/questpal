// Threshold RAG (spec §7.8, F70): the whole memory at or under 6K tokens; above it the last 2 recaps,
// the pinned facts and the top 8 by hybrid search (cosine + full-text, reciprocal rank fusion);
// full-text alone when Voyage is unreachable. PGlite with pgvector, the fake hash embedding, and a
// stand-in `fetch` for live mode: never the network.
import type { GameState } from '@questpal/rules';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../db/database.js';
import { memoryFacts, sessionRecaps } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { PlayRepository } from '../play/play.repository.js';
import { seedTestOneShot } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { DIMENSIONS, EmbeddingService, fakeEmbedding, VOYAGE_MODEL } from './embedding.service.js';
import { ALL_MEMORY_TOKENS, memoryQuery, MemoryService, rrf } from './memory.service.js';
import { fakeEmbeddings, fakeMemory } from './test-memory.js';

let database: Database;
let play: PlayRepository;
let versionId: string;

beforeAll(async () => {
  database = await testDatabase();
  play = new PlayRepository(database.db, new TableHub());
  versionId = await seedTestOneShot(database.db);
});
afterAll(() => database.close());

const playthrough = () =>
  play.create({ campaignVersionId: versionId, ageGroup: '9-10', heroes: [{ name: 'Wren', archetype: 'protector' }] }); // prettier-ignore

/** Stores facts as `SessionRecaps` does: embedded at write time (null vectors: Voyage was down). */
async function remember(
  playthroughId: string,
  facts: { text: string; pinned?: boolean; sessionNo?: number }[],
  embed = true,
) {
  const rows = await database.db
    .insert(memoryFacts)
    .values(
      facts.map((f) => ({
        playthroughId,
        kind: f.pinned ? ('promise' as const) : ('npc_fact' as const),
        text: f.text,
        entityIds: [],
        sessionNo: f.sessionNo ?? 1,
        pinned: f.pinned ?? false,
        embedding: embed ? fakeEmbedding(f.text) : null,
      })),
    )
    .returning({ id: memoryFacts.id, text: memoryFacts.text });
  return Object.fromEntries(rows.map((r) => [r.text, r.id]));
}
const recap = (playthroughId: string, sessionNo: number, parentLog: string) =>
  database.db.insert(sessionRecaps).values({ playthroughId, sessionNo, kidRecap: null, parentLog });

/** 40 filler facts about the weather: together well over 6K tokens, and none about the query. */
const filler = Array.from({ length: 40 }, (_, i) => ({
  text: `Weather note ${i}: ${'the clouds drifted slowly over the quiet hills '.repeat(14)}`,
}));

describe('reciprocal rank fusion', () => {
  it('orders a fixture by summed 1/(60 + rank)', () => {
    // a: 1/61 + 1/62, c: 1/63 + 1/61, b: 1/62, d: 1/63.
    expect(
      rrf([
        ['a', 'b', 'c'],
        ['c', 'a', 'd'],
      ]),
    ).toEqual(['a', 'c', 'b', 'd']);
    // One list alone keeps its order (the full-text-only fallback); ties keep first appearance.
    expect(rrf([['x', 'y']])).toEqual(['x', 'y']);
    expect(rrf([['p'], ['q']])).toEqual(['p', 'q']);
    expect(rrf([])).toEqual([]);
  });
});

describe('the fake embedding', () => {
  it('is deterministic, 512-dim and unit length; shared words are closer', () => {
    const a = fakeEmbedding('The baker lost her golden pie dish');
    expect(a).toEqual(fakeEmbedding('The baker lost her golden pie dish'));
    expect(a).toHaveLength(DIMENSIONS);
    expect(Math.hypot(...a)).toBeCloseTo(1);
    const dot = (x: number[], y: number[]) => x.reduce((n, v, i) => n + v * y[i]!, 0);
    expect(dot(a, fakeEmbedding('golden pie'))).toBeGreaterThan(
      dot(a, fakeEmbedding('a stormy sea')),
    );
    expect(Math.hypot(...fakeEmbedding('…'))).toBe(1); // no words still has a norm
  });
});

describe('threshold', () => {
  it('switches at 6K tokens: at the line everything goes in, one token over and it selects', async () => {
    // "Session 1 log: " is 15 characters; at 4 characters a token, 23,985 more make exactly 6,000.
    const at = await playthrough();
    await recap(at, 1, 'a'.repeat(ALL_MEMORY_TOKENS * 4 - 15));
    const all = await fakeMemory(database.db).forTurn(at, 'anything');
    expect(all.mode).toEqual({ mode: 'all', tokens: ALL_MEMORY_TOKENS, facts: 0, total: 0 });

    const over = await playthrough();
    await recap(over, 1, 'a'.repeat(ALL_MEMORY_TOKENS * 4 - 14));
    expect((await fakeMemory(database.db).forTurn(over, 'anything')).mode.mode).toBe('top');
  });

  it('under 6K: every recap and open fact, in session order, all ids logged', async () => {
    const id = await playthrough();
    await recap(id, 1, 'The party met Baker Bun.');
    // Two writes, as two sessions' end would make them (one write's facts share a timestamp).
    const ids = {
      ...(await remember(id, [{ text: 'Baker Bun lost her pie dish.' }])),
      ...(await remember(id, [{ text: 'Wren promised to find the dish.', pinned: true }])),
    };
    await database.db.insert(memoryFacts).values({ playthroughId: id, kind: 'npc_fact', text: 'A resolved fact.', entityIds: [], sessionNo: 1, resolvedAt: new Date() }); // prettier-ignore
    const m = await fakeMemory(database.db).forTurn(id, 'anything');
    expect(m.lines).toEqual([
      'Session 1 log: The party met Baker Bun.',
      '(npc_fact) Baker Bun lost her pie dish.',
      '(promise) Wren promised to find the dish.',
    ]);
    expect(m.factIds).toEqual(Object.values(ids));
    expect(m.mode).toMatchObject({ mode: 'all', facts: 2, total: 2 });
  });

  it('over 6K: the last 2 recaps, every pinned fact and the top 8 others, the relevant one first', async () => {
    const id = await playthrough();
    for (const n of [1, 2, 3]) await recap(id, n, `Session ${n} happened.`);
    const ids = await remember(id, [
      ...filler,
      { text: 'Wren promised the miller a new millstone.', pinned: true },
      { text: 'The ferryman hides a silver key under his boat.' },
    ]);
    const m = await new MemoryService(database.db, fakeEmbeddings()).forTurn(
      id,
      'I ask the ferryman about the silver key',
    );
    expect(m.lines.slice(0, 2)).toEqual(['Session 2 log: Session 2 happened.', 'Session 3 log: Session 3 happened.']); // prettier-ignore
    expect(m.lines[2]).toBe('(promise) Wren promised the miller a new millstone.');
    expect(m.lines[3]).toBe('(npc_fact) The ferryman hides a silver key under his boat.');
    expect(m.factIds.slice(0, 2)).toEqual([ids['Wren promised the miller a new millstone.'], ids['The ferryman hides a silver key under his boat.']]); // prettier-ignore
    expect(m.factIds.length).toBeLessThanOrEqual(1 + 8);
    expect(m.factIds.length).toBeGreaterThan(2); // the vector ranking fills the top 8 from the filler
    expect(m.mode).toMatchObject({ mode: 'top', facts: m.factIds.length, total: 42 });
  });
});

describe('hybrid search', () => {
  it('fuses both rankings: a fact only the vectors find and one only the words find both make the top 8', async () => {
    const id = await playthrough();
    const ids = await remember(id, [
      ...filler,
      { text: 'A whale sings over the ocean.' },
      { text: 'The ferryman hides a silver key under his boat.' },
    ]);
    // The query's vector sits on the whale fact, though the query shares no word with it.
    const nearWhale = { embed: async () => [fakeEmbedding('A whale sings over the ocean.')] } as unknown as EmbeddingService; // prettier-ignore
    const hybrid = await new MemoryService(database.db, nearWhale).forTurn(
      id,
      'Where is the silver key?',
    );
    expect(hybrid.factIds).toContain(ids['A whale sings over the ocean.']);
    expect(hybrid.factIds).toContain(ids['The ferryman hides a silver key under his boat.']);
    expect(hybrid.factIds).toHaveLength(8);
    // Full-text alone finds only the key.
    const words = await new MemoryService(database.db, new EmbeddingService({ mode: 'live' })).forTurn(id, 'Where is the silver key?'); // prettier-ignore
    expect(words.factIds).toEqual([ids['The ferryman hides a silver key under his boat.']]);
  });
});

describe('without Voyage', () => {
  const live = (f?: typeof fetch) => new EmbeddingService({ mode: 'live', apiKey: f ? 'test-voyage-key' : undefined, fetch: f }); // prettier-ignore

  it('no key, a failed request or a bad reply embeds nothing', async () => {
    expect(await live().embed(['x'], 'query')).toBeNull();
    expect(await live(() => Promise.reject(new Error('fetch failed'))).embed(['x'], 'query')).toBeNull(); // prettier-ignore
    expect(await live(async () => new Response('{}', { status: 503 })).embed(['x'], 'query')).toBeNull(); // prettier-ignore
    expect(await live(async () => Response.json({ data: [{ index: 0, embedding: [1, 2] }] })).embed(['x'], 'query')).toBeNull(); // prettier-ignore
  });

  it('asks Voyage for voyage-4-lite at 512 dimensions and keeps the reply order', async () => {
    let body: Record<string, unknown> = {};
    const v = (x: number) => Array.from({ length: DIMENSIONS }, () => x);
    const service = live(async (_url, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({
        data: [
          { index: 1, embedding: v(2) },
          { index: 0, embedding: v(1) },
        ],
      });
    });
    expect(await service.embed(['a', 'b'], 'document')).toEqual([v(1), v(2)]);
    expect(body).toEqual({ input: ['a', 'b'], model: VOYAGE_MODEL, input_type: 'document', output_dimension: 512 }); // prettier-ignore
  });

  it('over 6K the search falls back to Postgres full-text alone', async () => {
    const id = await playthrough();
    // Facts written while Voyage was down have no vectors; the query can't be embedded either.
    const ids = await remember(id, [...filler, { text: 'The ferryman hides a silver key under his boat.' }], false); // prettier-ignore
    const m = await new MemoryService(database.db, live()).forTurn(id, 'Where is the silver key?');
    // Only the one fact shares a word with the query: full-text finds it and nothing else.
    expect(m.factIds).toEqual([ids['The ferryman hides a silver key under his boat.']]);
    expect(m.mode).toMatchObject({ mode: 'top', facts: 1, total: 41 });
  });
});

describe('the query', () => {
  it("is this round's actions, the location's name and the discovered NPCs that were named", async () => {
    const { state } = await play.load(await playthrough());
    const npc = state.campaign.npcs[0]!;
    const place = state.campaign.locations.find((l) => l.id === state.locationId)!.name;
    const actions = [{ heroId: state.heroes[0]!.id, text: 'I wave' }];
    const unmet = memoryQuery(state, actions, `${npc.name} waves back.`);
    expect(unmet).toBe(`I wave\n${place}`); // not discovered yet: not "present"
    const met: GameState = { ...state, discovered: { ...state.discovered, npc: [npc.id] } };
    expect(memoryQuery(met, actions, `${npc.name} waves back.`)).toBe(
      `I wave\n${place}\n${npc.name}`,
    );
    expect(memoryQuery(met, actions, 'Nobody is here.')).toBe(`I wave\n${place}`);
  });
});

it('a deleted playthrough takes its embedded facts with it', async () => {
  const id = await playthrough();
  await remember(id, [{ text: 'x' }]);
  const { playthroughs } = await import('../db/schema.js');
  await database.db.delete(playthroughs).where(eq(playthroughs.id, id));
  expect(await database.db.select().from(memoryFacts).where(eq(memoryFacts.playthroughId, id))).toEqual([]); // prettier-ignore
});
