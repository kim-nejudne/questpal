// The production numbers §8's log-based rows need (F79a): prompt caching's counterfactual cost,
// gathered rounds, streaming and generation repair, over the last LOG_DAYS days. The runner reads
// them with EVAL_INGEST_TOKEN (CI never holds the database URL). Aggregates only: no id or text.
import { PRICES, type EvalLogs, type GenerationStep, type ModelId } from '@questpal/shared';
import { and, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { generationRuns, llmCalls, playthroughs, turns } from '../db/schema.js';

/** Guest transcripts are kept 30 days (§9.6), so older rounds have no turns to read. */
export const LOG_DAYS = 30;

// `case`, since Postgres may evaluate an `and`'s sides in either order.
const MESSAGES = sql`(case when jsonb_typeof(${turns.actions}) = 'array' then jsonb_array_length(${turns.actions}) else 0 end)`; // prettier-ignore
const num = (q: ReturnType<typeof sql>) => q.mapWith(Number);

export async function evalLogs(db: Db, now: Date): Promise<EvalLogs> {
  const since = new Date(now.getTime() - LOG_DAYS * 86_400_000);
  const dmSince = and(eq(llmCalls.purpose, 'dm'), gte(llmCalls.createdAt, since));
  const [[newest], demo, [sessions], [rounds], [streaming], runs] = await Promise.all([
    db
      .select({ model: llmCalls.model, promptHash: llmCalls.promptHash })
      .from(llmCalls)
      .where(eq(llmCalls.purpose, 'dm'))
      .orderBy(desc(llmCalls.createdAt))
      .limit(1),
    // A demo session's DM calls, by model: what they cost, and their input with no cache at all.
    db
      .select({
        model: llmCalls.model,
        usd: num(sql`coalesce(sum(${llmCalls.costUsd}), 0)`),
        input: num(sql`coalesce(sum(${llmCalls.inputTokens} + ${llmCalls.cacheReadTokens} + ${llmCalls.cacheWriteTokens}), 0)`), // prettier-ignore
        output: num(sql`coalesce(sum(${llmCalls.outputTokens}), 0)`),
      })
      .from(llmCalls)
      .innerJoin(turns, eq(turns.id, llmCalls.turnId))
      .innerJoin(playthroughs, eq(playthroughs.id, turns.playthroughId))
      .where(and(dmSince, eq(llmCalls.category, 'demo'), isNotNull(playthroughs.guestSessionId)))
      .groupBy(llmCalls.model),
    db
      .select({ n: num(sql`count(distinct ${playthroughs.guestSessionId})`) })
      .from(llmCalls)
      .innerJoin(turns, eq(turns.id, llmCalls.turnId))
      .innerJoin(playthroughs, eq(playthroughs.id, turns.playthroughId))
      .where(and(dmSince, eq(llmCalls.category, 'demo'), isNotNull(playthroughs.guestSessionId))),
    // A family table's DM turn is one gathered round; its actions are the messages it gathered.
    db
      .select({
        rounds: num(sql`count(*)`),
        messages: num(sql`coalesce(sum(${MESSAGES}), 0)`),
        // Spelled out: inside a subquery drizzle would leave `turns.id` unqualified.
        dmCalls: num(sql`coalesce(sum((select count(*) from llm_calls c where c.turn_id = turns.id and c.purpose = 'dm')), 0)`), // prettier-ignore
      })
      .from(turns)
      .where(and(isNotNull(turns.tableId), gte(turns.createdAt, since), sql`${MESSAGES} > 0`)),
    db
      .select({
        calls: num(sql`count(*)`),
        ttftMs: sql`avg(${llmCalls.ttftMs})`.mapWith((v) => (v === null ? null : Number(v))),
        totalMs: sql`avg(${llmCalls.totalMs})`.mapWith((v) => (v === null ? null : Number(v))),
      })
      .from(llmCalls)
      .where(
        and(dmSince, isNull(llmCalls.error), isNotNull(llmCalls.ttftMs), isNotNull(llmCalls.totalMs)), // prettier-ignore
      ),
    // shortcut: reads 30 days of runs' step traces; a handful a day. Count in SQL if that grows.
    db
      .select({ steps: generationRuns.steps })
      .from(generationRuns)
      .where(gte(generationRuns.createdAt, since)),
  ]);

  let usd = 0;
  let uncachedUsd = 0;
  for (const m of demo) {
    const p = PRICES[m.model as ModelId];
    usd += m.usd;
    // An unknown model's calls count at their real cost on both sides.
    uncachedUsd += p ? (m.input * p.input + m.output * p.output) / 1_000_000 : m.usd;
  }

  const generation = { runs: 0, firstTry: 0, repaired: 0 };
  const balance = { campaigns: 0, encounters: 0, before: 0, after: 0 };
  for (const { steps } of runs) {
    // The first pass tunes the draft as written; later passes tune a repaired one.
    const tuned = (steps as GenerationStep[]).find((s) => s.step === 'balance' && s.inTarget)?.inTarget; // prettier-ignore
    if (tuned) {
      balance.campaigns++;
      balance.encounters += tuned.of;
      balance.before += tuned.before;
      balance.after += tuned.after;
    }
    const checks = (steps as GenerationStep[]).filter((s) => s.step === 'validate');
    if (!checks.length) continue;
    generation.runs++;
    if (checks[0]!.status === 'ok') generation.firstTry++;
    if (checks.some((s) => s.status === 'ok')) generation.repaired++;
  }

  return {
    days: LOG_DAYS,
    dm: newest ? { model: newest.model, promptHash: newest.promptHash } : null,
    caching: { sessions: sessions!.n, usd, uncachedUsd },
    rounds: rounds!,
    streaming: streaming!,
    generation,
    balance,
  };
}
