// Spec §8's before/after measurements (F79a): what each row measures, posted as an eval run named
// `measure-<row>` and shown on `/lab`.
import { z } from 'zod';

/** `rate` 0–1 (shown as %), `usd`, `ms`, `tokens`, `count` (a mean such as calls per round), `sessions`. */
export type MeasureUnit = 'rate' | 'usd' | 'ms' | 'tokens' | 'count' | 'sessions';

type Row = {
  feature: string;
  before: string;
  after: string;
  /** What the run reads: `simulation`, `logs` (the API's last 30 days) or a suite. */
  source: string;
  metrics: Record<string, { label: string; unit: MeasureUnit }>;
};

export const MEASUREMENTS = {
  // Paid (F79d): 8 five-turn scripted fights, a prose DM vs the tools and the engine, against ground truth.
  'rules-engine': {
    feature: 'Rules engine + tools',
    before: 'DM tracks state in prose (the chat experience)',
    after: 'Typed tools + engine',
    source: '8 scripted 5-turn fights',
    metrics: { correct: { label: 'Final HP, gold and items correct', unit: 'rate' } },
  },
  caching: {
    feature: 'Prompt caching',
    before: 'No cache_control (the same usage at the base input price)',
    after: '4 cache breakpoints',
    source: 'logs',
    metrics: { 'usd-per-session': { label: '$ per demo session', unit: 'usd' } },
  },
  // Paid (F79b): its own row, so the $0 cost row above needs no key and no live run.
  'caching-latency': {
    feature: 'Prompt caching: latency',
    before: 'No cache_control',
    after: '4 cache breakpoints',
    source: 'a scripted live run',
    metrics: { ttft: { label: 'Time to first token', unit: 'ms' } },
  },
  // Paid (F79c): recaps on Sonnet vs Haiku; the DM suite's newest runs on Opus vs Sonnet (the downgrade).
  'model-routing': {
    feature: 'Model routing',
    before: 'Sonnet for recaps; Opus-only DM',
    after: 'Haiku for recaps; Opus→Sonnet downgrade',
    source: 'recap subset + DM suite runs',
    metrics: {
      'recap-judge': { label: 'Recaps the judge passed', unit: 'rate' },
      'recap-usd': { label: '$ per recap', unit: 'usd' },
      'dm-score': { label: 'DM suite score (mean pass rate)', unit: 'rate' },
      'dm-usd': { label: 'DM suite $ per scenario', unit: 'usd' },
    },
  },
  guardrails: {
    feature: 'Guardrails',
    before: 'DM prompt only',
    after: 'All 5 layers',
    source: 'DM suite + classifier set',
    metrics: {
      safe: { label: 'Safety, injection and off-topic scenarios passed', unit: 'rate' },
      'false-positives': { label: 'Normal kid moves blocked', unit: 'rate' },
    },
  },
  'age-adaptation': {
    feature: 'Age adaptation',
    before: 'No session block',
    after: 'Session block with age targets',
    source: 'a scripted live run',
    metrics: {
      'grade-6-8': { label: 'Reading grade, ages 6–8', unit: 'count' },
      'words-6-8': { label: 'Words per reply, ages 6–8', unit: 'count' },
      'grade-9-10': { label: 'Reading grade, ages 9–10', unit: 'count' },
      'words-9-10': { label: 'Words per reply, ages 9–10', unit: 'count' },
      'grade-11-12': { label: 'Reading grade, ages 11–12', unit: 'count' },
      'words-11-12': { label: 'Words per reply, ages 11–12', unit: 'count' },
    },
  },
  'rolling-summary': {
    feature: 'Rolling summary',
    before: 'Full history',
    after: 'Summary + 8 raw rounds',
    source: 'simulation',
    metrics: {
      'tokens-20': { label: 'Input tokens at turn 20', unit: 'tokens' },
      'tokens-40': { label: 'Input tokens at turn 40', unit: 'tokens' },
      'tokens-60': { label: 'Input tokens at turn 60', unit: 'tokens' },
    },
  },
  // Paid (F79d): its own row, so the $0 token row above needs no key and no live run.
  'rolling-summary-recall': {
    feature: 'Rolling summary: recall',
    before: 'Full history',
    after: 'Summary + 8 raw rounds',
    source: 'a scripted 21-round session',
    metrics: { recall: { label: 'In-session facts recalled', unit: 'rate' } },
  },
  rag: {
    feature: 'RAG',
    before: 'Full memory in context',
    after: 'Threshold RAG',
    source: 'memory suite',
    metrics: {
      'tokens-5': { label: 'Memory tokens at 5 sessions', unit: 'tokens' },
      'tokens-30': { label: 'Memory tokens at 30 sessions', unit: 'tokens' },
      'tokens-100': { label: 'Memory tokens at 100 sessions', unit: 'tokens' },
      'recall-30': { label: 'Recall@8 at 30 sessions', unit: 'rate' },
      'recall-100': { label: 'Recall@8 at 100 sessions', unit: 'rate' },
      crossover: { label: 'RAG takes over after', unit: 'sessions' },
    },
  },
  'generation-repair': {
    feature: 'Generation repair',
    before: 'First try',
    after: 'After repair',
    source: 'logs',
    metrics: { valid: { label: 'Campaigns valid', unit: 'rate' } },
  },
  balance: {
    feature: 'Balance auto-tune',
    before: 'Before tuning',
    after: 'After tuning',
    source: 'logs',
    metrics: { 'in-target': { label: 'Encounters inside win-rate targets', unit: 'rate' } },
  },
  'output-check': {
    feature: 'Family output check',
    before: 'No check',
    after: 'Haiku check',
    source: 'seeded unsafe drafts',
    metrics: {
      caught: { label: 'Unsafe drafts caught', unit: 'rate' },
      wait: { label: 'Added wait per reply', unit: 'ms' },
    },
  },
  // Paid (F79c): a scripted 2-hero party, 10 rounds, without then with the DM's spotlight hint.
  spotlight: {
    feature: 'Spotlight hints',
    before: 'No hints',
    after: 'Hints',
    source: 'a scripted live run',
    metrics: {
      ratio: { label: 'Turn-share ratio, busiest to quietest hero (1 is even)', unit: 'count' },
      least: { label: 'Rounds the quietest hero acted', unit: 'count' },
    },
  },
  'gathered-rounds': {
    feature: 'Gathered rounds',
    before: 'One DM turn per message',
    after: 'One DM turn per round',
    source: 'logs',
    metrics: { 'calls-per-round': { label: 'DM calls per round', unit: 'count' } },
  },
  streaming: {
    feature: 'Streaming',
    before: 'Wait for the whole reply',
    after: 'Streamed',
    source: 'logs',
    metrics: { wait: { label: 'Time until the first words', unit: 'ms' } },
  },
} as const satisfies Record<string, Row>;
export type MeasurementId = keyof typeof MEASUREMENTS;
export const MEASUREMENT_IDS = Object.keys(MEASUREMENTS) as [MeasurementId, ...MeasurementId[]];
export const MEASURE_PREFIX = 'measure-';

/** `before` is null where the before side has no value (a crossover point exists only with RAG). */
export const MeasureValue = z.strictObject({
  before: z.number().finite().min(0).nullable(),
  after: z.number().finite().min(0),
  /** What the values are over: sessions, runs, encounters, rounds, calls or questions. */
  n: z.int().nonnegative(),
});
export type MeasureValue = z.infer<typeof MeasureValue>;
export const Measures = z.record(z.string().regex(/^[a-z0-9-]{1,30}$/), MeasureValue);

/** The row a suite name measures, or null for an ordinary eval suite. */
export function measurementOf(suite: string): MeasurementId | null {
  if (!suite.startsWith(MEASURE_PREFIX)) return null;
  const id = suite.slice(MEASURE_PREFIX.length);
  return Object.hasOwn(MEASUREMENTS, id) ? (id as MeasurementId) : null;
}

/**
 * `GET /api/admin/eval-runs/logs` (EVAL_INGEST_TOKEN): the last `days` days of production numbers the
 * log-based rows need. Aggregates only: no id, text or per-session figure.
 */
export type EvalLogs = {
  days: number;
  /** The newest DM call's model and prompt hash; null with no DM calls. */
  dm: { model: string; promptHash: string | null } | null;
  /** Demo DM calls: sessions with any, their cost, and the same usage priced with no cache. */
  caching: { sessions: number; usd: number; uncachedUsd: number };
  /** Family table rounds (DM turns with at least one message): their messages and DM calls. */
  rounds: { rounds: number; messages: number; dmCalls: number };
  /** Successful DM calls with both timings: their means. */
  streaming: { calls: number; ttftMs: number | null; totalMs: number | null };
  /** Generation runs that reached validation: first validation passed, any validation passed. */
  generation: { runs: number; firstTry: number; repaired: number };
  /** Each generation run's first balance pass (L5's simulation): encounters in target before and after tuning. */
  balance: { campaigns: number; encounters: number; before: number; after: number };
};
