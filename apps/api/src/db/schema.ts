import type { ModelId } from '@questpal/shared';
import {
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Kill switches (spec §6, §9.5). Seeded off by the first migration; FlagsService reads them.
export const FLAG_KEYS = ['demo_enabled', 'family_enabled', 'generation_enabled'] as const;
export type FlagKey = (typeof FLAG_KEYS)[number];
export const flags = pgTable('flags', {
  key: text('key').primaryKey(),
  value: boolean('value').notNull().default(false),
});

// Spend categories and LLM call purposes (spec §7.11).
export const SPEND_CATEGORIES = ['demo', 'family', 'testing', 'reserve'] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];
export const LLM_PURPOSES = [
  'dm',
  'classifier',
  'output-check',
  'summary',
  'recap',
  'generation',
  'repair',
  'review',
  'judge',
] as const;
export type LlmPurpose = (typeof LLM_PURPOSES)[number];

const usd = (name: string) => numeric(name, { precision: 14, scale: 8, mode: 'number' });
const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

// One row per category, seeded by migration 0001: SpendService locks it (FOR UPDATE) while it checks the caps.
export const spendCategories = pgTable('spend_categories', {
  category: text('category', { enum: SPEND_CATEGORIES }).primaryKey(),
});

// One row per reservation (spec §6, A2). Counted at amount_usd unless released; settle replaces the
// worst case with the real cost.
export const spendLedger = pgTable(
  'spend_ledger',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    reservationId: uuid('reservation_id').notNull().unique().defaultRandom(),
    category: text('category', { enum: SPEND_CATEGORIES }).notNull(),
    amountUsd: usd('amount_usd').notNull(),
    status: text('status', { enum: ['reserved', 'settled', 'released'] }).notNull(),
    llmCallId: uuid('llm_call_id'),
    model: text('model').$type<ModelId>().notNull(),
    purpose: text('purpose', { enum: LLM_PURPOSES }).notNull(),
    // The guest session's id (never its token) for demo calls, for the per-session cap; optional elsewhere.
    sessionId: text('session_id'),
    createdAt: at('created_at').notNull(),
    settledAt: at('settled_at'),
  },
  (t) => [
    index('spend_ledger_category_created_idx').on(t.category, t.createdAt),
    index('spend_ledger_status_created_idx').on(t.status, t.createdAt),
    index('spend_ledger_session_idx').on(t.sessionId),
  ],
);

// One row per Anthropic API call (spec §7.11). The referenced tables arrive with later features.
// `error` holds a code, never a provider message; no column holds player input, names, IPs or keys.
// `tool_calls` carries DM tool arguments (model text), so guest rows lose it with their transcripts (§9.6).
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: uuid('turn_id'),
    generationRunId: uuid('generation_run_id'),
    evalRunId: uuid('eval_run_id'),
    category: text('category', { enum: SPEND_CATEGORIES }).notNull(),
    purpose: text('purpose', { enum: LLM_PURPOSES }).notNull(),
    model: text('model').$type<ModelId>().notNull(),
    promptHash: text('prompt_hash'),
    inputTokens: integer('input_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costUsd: usd('cost_usd').notNull().default(0),
    ttftMs: integer('ttft_ms'),
    totalMs: integer('total_ms'),
    stopReason: text('stop_reason'),
    toolCalls: jsonb('tool_calls'),
    rejections: jsonb('rejections'),
    guardrailVerdicts: jsonb('guardrail_verdicts'),
    retrievedFactIds: uuid('retrieved_fact_ids').array(),
    error: text('error'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('llm_calls_turn_idx').on(t.turnId),
    index('llm_calls_category_created_idx').on(t.category, t.createdAt),
  ],
);

// Per-day totals, kept after transcripts are deleted (spec §6, §9.6).
export const dailyRollups = pgTable(
  'daily_rollups',
  {
    day: date('day', { mode: 'string' }).notNull(),
    category: text('category', { enum: SPEND_CATEGORIES }).notNull(),
    calls: integer('calls').notNull().default(0),
    tokens: bigint('tokens', { mode: 'number' }).notNull().default(0),
    costUsd: usd('cost_usd').notNull().default(0),
    demoSessions: integer('demo_sessions').notNull().default(0),
    completions: integer('completions').notNull().default(0),
    flags: integer('flags').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.category] })],
);

// Alerts that fire once (spend thresholds, spec §7.11): the insert that wins sends it, so a restart or
// a second instance never repeats one. Keys hold categories, periods and percentages only.
export const alertsSent = pgTable('alerts_sent', {
  key: text('key').primaryKey(),
  sentAt: at('sent_at').notNull(),
});
