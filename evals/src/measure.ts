// Spec §8's $0 before/after measurements (F79a), run as `pnpm eval measure-<row>`. Each turns its
// inputs into before/after values: the API's own context builder, the memory suite,
// or production aggregates read from `GET /api/admin/eval-runs/logs` (live) or a fixture (fake, CI).
import { estimateTokens, loadPrompt } from '@questpal/prompts';
import { newGame } from '@questpal/rules';
import {
  Campaign,
  MODELS,
  type EvalLogs,
  type MeasureValue,
  type MeasurementId,
  type ModelId,
} from '@questpal/shared';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  buildTurnContext,
  EXAMPLES,
  RAW_ROUNDS,
  type PastRound,
  type TurnContext,
} from '../../apps/api/src/dm/context.js';
import { ALL_MEMORY_TOKENS } from '../../apps/api/src/memory/memory.service.js';
import type { MemoryResult } from './memory.js';

export type Measures = Record<string, MeasureValue>;

const mean = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
const v = (before: number | null, after: number, n: number): MeasureValue => ({ before, after, n });

// ---- From the logs.

const Num = z.number().finite().min(0);
/** The runner checks what the API sends before it posts anything built from it. */
export const EvalLogsResponse = z.object({
  days: z.int().positive(),
  dm: z.object({ model: z.string(), promptHash: z.string().nullable() }).nullable(),
  caching: z.object({ sessions: z.int().min(0), usd: Num, uncachedUsd: Num }),
  rounds: z.object({ rounds: z.int().min(0), messages: z.int().min(0), dmCalls: z.int().min(0) }),
  streaming: z.object({ calls: z.int().min(0), ttftMs: Num.nullable(), totalMs: Num.nullable() }),
  generation: z.object({ runs: z.int().min(0), firstTry: z.int().min(0), repaired: z.int().min(0) }), // prettier-ignore
  balance: z.object({ campaigns: z.int().min(0), encounters: z.int().min(0), before: z.int().min(0), after: z.int().min(0) }), // prettier-ignore
}) satisfies z.ZodType<EvalLogs>;

export const LOGS_FIXTURE = new URL('../measure/logs.json', import.meta.url);
export const loadLogsFixture = (): EvalLogs =>
  EvalLogsResponse.parse(JSON.parse(readFileSync(LOGS_FIXTURE, 'utf8')));

/** A measure needs data; with none, the reason (the run ends inconclusive and posts nothing). */
type FromLogs = (logs: EvalLogs) => Measures | string;

/** $ per demo session, as charged and with every input token at the base price (no cache). */
export const cachingMeasures: FromLogs = ({ caching: c, days }) =>
  c.sessions === 0
    ? `no demo sessions with DM calls in the last ${days} days`
    : { 'usd-per-session': v(c.uncachedUsd / c.sessions, c.usd / c.sessions, c.sessions) };

/**
 * DM calls per round. After: the logged calls of each gathered round. Before: every message its
 * own DM turn, each making as many calls as a logged turn does.
 */
export const roundsMeasures: FromLogs = ({ rounds: r, days }) => {
  if (r.rounds === 0) return `no family table rounds in the last ${days} days`;
  const perTurn = mean(r.dmCalls, r.rounds);
  return { 'calls-per-round': v(mean(r.messages, r.rounds) * perTurn, perTurn, r.rounds) };
};

/** Time until the first words: the whole reply without streaming, the first token with it. */
export const streamingMeasures: FromLogs = ({ streaming: s, days }) =>
  s.calls === 0 || s.ttftMs === null || s.totalMs === null
    ? `no timed DM calls in the last ${days} days`
    : { wait: v(Math.round(s.totalMs), Math.round(s.ttftMs), s.calls) };

/** Share of generation runs whose first validation passed, and whose validation passed at all. */
export const generationMeasures: FromLogs = ({ generation: g, days }) =>
  g.runs === 0
    ? `no generation runs reached validation in the last ${days} days`
    : { valid: v(g.firstTry / g.runs, g.repaired / g.runs, g.runs) };

/** Encounters of generated campaigns inside their win-rate targets as written, then after L5's auto-tune. */
export const balanceMeasures: FromLogs = ({ balance: b, days }) =>
  b.encounters === 0
    ? `no generation runs reached the balance check in the last ${days} days`
    : { 'in-target': v(b.before / b.encounters, b.after / b.encounters, b.encounters) };

export const LOG_MEASURES = {
  balance: balanceMeasures,
  caching: cachingMeasures,
  'gathered-rounds': roundsMeasures,
  streaming: streamingMeasures,
  'generation-repair': generationMeasures,
} satisfies Partial<Record<MeasurementId, FromLogs>>;

/** The model and prompt a log measure describes: the newest DM call's, when it names a known one. */
export function logsModel(logs: EvalLogs): { model: ModelId; promptHash: string } {
  const known = (Object.values(MODELS) as string[]).includes(logs.dm?.model ?? '');
  const hash = logs.dm?.promptHash ?? '';
  return {
    model: known ? (logs.dm!.model as ModelId) : MODELS.sonnet,
    promptHash: /^[0-9a-f]{64}$/.test(hash) ? hash : loadPrompt('dm-core').hash,
  };
}

// ---- From the API's own context builder.

const ONE_SHOT = new URL('../../packages/shared/fixtures/test-oneshot.json', import.meta.url);

/** §7.12's turns where the rolling summary is measured. */
export const SUMMARY_TURNS = [20, 40, 60] as const;
/** The summary at its ≤400-token cap (F21): the after side's worst case. */
const SUMMARY = 'The heroes crossed the old bridge and met a friendly guide. '.repeat(27).slice(0, 1600); // prettier-ignore

const tokensOf = (c: Pick<TurnContext, 'system' | 'messages' | 'tools'>) =>
  estimateTokens(
    [
      JSON.stringify(c.tools ?? []),
      ...c.system.map((b) => b.text),
      ...c.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))), // prettier-ignore
    ].join('\n'),
  );

/**
 * Input tokens of the DM's turn at turns 20, 40 and 60 of one session: every past round in the
 * messages (before), or the summary and the last 8 rounds (after). Each round is the 9–10 example.
 */
export function rollingSummaryMeasures(): Measures {
  const campaign = Campaign.parse(JSON.parse(readFileSync(ONE_SHOT, 'utf8')));
  const state = newGame(campaign, { ageGroup: '9-10', heroes: [{ id: 'hero-1', name: 'Wren', archetype: 'protector' }] }); // prettier-ignore
  const ex = EXAMPLES['9-10'];
  const round: PastRound = { actions: [{ heroId: 'hero-1', text: ex.player }], narration: ex.dm };
  const base = { state, mode: 'family' as const, strictness: 'standard' as const, actions: round.actions }; // prettier-ignore
  // buildTurnContext keeps at most 12 rounds (a failed fold's fallback), so the full history is
  // the context with none plus each round's two messages.
  const empty = tokensOf(buildTurnContext({ ...base, rounds: [] }));
  const one = tokensOf(buildTurnContext({ ...base, rounds: [round] })) - empty;
  return Object.fromEntries(
    SUMMARY_TURNS.map((turn) => {
      const past = turn - 1;
      const after = tokensOf(buildTurnContext({ ...base, summary: SUMMARY, rounds: Array<PastRound>(RAW_ROUNDS).fill(round) })); // prettier-ignore
      return [`tokens-${turn}`, v(empty + past * one, after, 1)];
    }),
  );
}

// ---- From the memory suite.

/**
 * Full memory against the RAG block, from a memory run: tokens at each size, recall@8 where §11.2
 * gates it (all memory in context always holds the answer), and the session count where the whole
 * memory passes ALL_MEMORY_TOKENS, so RAG takes over (from the largest memory's tokens per session).
 */
export function ragMeasures(results: MemoryResult[]): Measures {
  const out: Measures = {};
  for (const r of results) {
    out[`tokens-${r.sessions}`] = v(r.allTokens, r.blockTokens, r.questions);
    if (r.sessions !== 5) out[`recall-${r.sessions}`] = v(1, r.recall, r.questions);
  }
  const largest = results.reduce<MemoryResult | undefined>((a, r) => (a && a.sessions >= r.sessions ? a : r), undefined); // prettier-ignore
  if (largest && largest.allTokens > 0)
    out.crossover = v(null, Math.floor(ALL_MEMORY_TOKENS / (largest.allTokens / largest.sessions)), largest.sessions); // prettier-ignore
  return out;
}
