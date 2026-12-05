// The DM's memory block for one turn (spec §7.8): automatic, no LLM call. Everything when the recaps
// and facts fit in 6K tokens; above that the last 2 recaps, the pinned facts and the top 8 others by
// hybrid search (pgvector cosine + Postgres full-text, merged by reciprocal rank fusion). Without a
// query embedding (Voyage unreachable) the search is full-text only. DM-side text: never to players.
import { Inject, Injectable } from '@nestjs/common';
import { estimateTokens } from '@questpal/prompts';
import type { GameState } from '@questpal/rules';
import { and, asc, cosineDistance, desc, eq, isNotNull, isNull, not, sql } from 'drizzle-orm'; // prettier-ignore
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { memoryFacts, sessionRecaps, type MemoryMode } from '../db/schema.js';
import type { PlayerAction } from '../dm/context.js';
import { EmbeddingService, words } from './embedding.service.js';

/** §7.8: at or under this, the whole memory goes in. */
export const ALL_MEMORY_TOKENS = 6000;
export const LAST_RECAPS = 2;
export const TOP_FACTS = 8;
/** Candidates each ranking contributes to the fusion. */
const CANDIDATES = 20;
/** The usual RRF constant (Cormack et al.). */
const RRF_K = 60;

export type TurnMemory = {
  /** Lines for the memory block, escaped by `buildTurnContext`. */
  lines: string[];
  /** The facts in the block, logged on every DM call of the turn (`llm_calls.retrieved_fact_ids`). */
  factIds: string[];
  mode: MemoryMode;
};

/** Reciprocal rank fusion: each list adds 1/(k + rank); ties keep the order of first appearance. */
export function rrf(lists: string[][], k = RRF_K): string[] {
  const score = new Map<string, number>();
  for (const list of lists)
    list.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)!);
}

/**
 * §7.8 Query: this round's player actions, the current location's name, and the NPCs present.
 * SPEC-QUESTION: the engine does not place NPCs, so "present" is the discovered NPCs the last
 * narration or this round's actions name (DECISIONS 90).
 */
export function memoryQuery(state: GameState, actions: PlayerAction[], lastNarration = ''): string {
  const said = [...actions.map((a) => a.text), lastNarration].join(' ').toLowerCase();
  const place = state.campaign.locations.find((l) => l.id === state.locationId)?.name ?? '';
  const npcs = state.campaign.npcs
    .filter((n) => state.discovered.npc.includes(n.id) && said.includes(n.name.toLowerCase()))
    .map((n) => n.name);
  return [...actions.map((a) => a.text), place, ...npcs].join('\n');
}

export const recapLine = (r: { sessionNo: number; parentLog: string }) =>
  `Session ${r.sessionNo} log: ${r.parentLog}`;
export const factLine = (f: { kind: string; text: string }) => `(${f.kind}) ${f.text}`;

@Injectable()
export class MemoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EmbeddingService) private readonly embeddings: EmbeddingService,
  ) {}

  async forTurn(playthroughId: string, query: string): Promise<TurnMemory> {
    const recaps = await this.db
      .select({ sessionNo: sessionRecaps.sessionNo, parentLog: sessionRecaps.parentLog })
      .from(sessionRecaps)
      .where(eq(sessionRecaps.playthroughId, playthroughId))
      .orderBy(asc(sessionRecaps.sessionNo));
    const open = and(eq(memoryFacts.playthroughId, playthroughId), isNull(memoryFacts.resolvedAt));
    const facts = await this.db
      .select({
        id: memoryFacts.id,
        kind: memoryFacts.kind,
        text: memoryFacts.text,
        pinned: memoryFacts.pinned,
      }) // prettier-ignore
      .from(memoryFacts)
      .where(open)
      .orderBy(asc(memoryFacts.sessionNo), asc(memoryFacts.createdAt), asc(memoryFacts.id));

    const all = [...recaps.map(recapLine), ...facts.map(factLine)];
    const allTokens = estimateTokens(all.join('\n'));
    if (allTokens <= ALL_MEMORY_TOKENS)
      return {
        lines: all,
        factIds: facts.map((f) => f.id),
        mode: { mode: 'all', tokens: allTokens, facts: facts.length, total: facts.length },
      };

    const top = await this.search(playthroughId, query);
    const byId = new Map(facts.map((f) => [f.id, f]));
    const chosen = [...facts.filter((f) => f.pinned), ...top.flatMap((id) => byId.get(id) ?? [])];
    const lines = [...recaps.slice(-LAST_RECAPS).map(recapLine), ...chosen.map(factLine)];
    return {
      lines,
      factIds: chosen.map((f) => f.id),
      mode: { mode: 'top', tokens: estimateTokens(lines.join('\n')), facts: chosen.length, total: facts.length }, // prettier-ignore
    };
  }

  /** The top unpinned open facts for the query, best first. */
  private async search(playthroughId: string, query: string): Promise<string[]> {
    const candidates = and(
      eq(memoryFacts.playthroughId, playthroughId),
      isNull(memoryFacts.resolvedAt),
      not(memoryFacts.pinned),
    );
    const lists: string[][] = [];
    const [vector] = (await this.embeddings.embed([query], 'query')) ?? [];
    if (vector) {
      const rows = await this.db
        .select({ id: memoryFacts.id })
        .from(memoryFacts)
        .where(and(candidates, isNotNull(memoryFacts.embedding)))
        .orderBy(cosineDistance(memoryFacts.embedding, vector), asc(memoryFacts.id))
        .limit(CANDIDATES);
      lists.push(rows.map((r) => r.id));
    }
    // Any of the query's words: letters and digits only, so the tsquery syntax can't break.
    const terms = [...new Set(words(query))].slice(0, 64);
    if (terms.length) {
      const q = sql`to_tsquery('english', ${terms.join(' | ')})`;
      const rows = await this.db
        .select({ id: memoryFacts.id })
        .from(memoryFacts)
        .where(and(candidates, sql`${memoryFacts.tsv} @@ ${q}`))
        .orderBy(desc(sql`ts_rank(${memoryFacts.tsv}, ${q})`), asc(memoryFacts.id))
        .limit(CANDIDATES);
      lists.push(rows.map((r) => r.id));
    }
    return rrf(lists).slice(0, TOP_FACTS);
  }
}
