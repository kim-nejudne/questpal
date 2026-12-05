// `/admin` (spec §9.5, §7.11): the kill switches and what the overview returns (F37).
import { z } from 'zod';

/** The kill switches: DB flags, all off when the database is created (spec §9.5). */
export const FLAG_KEYS = ['demo_enabled', 'family_enabled', 'generation_enabled'] as const;
export type FlagKey = (typeof FLAG_KEYS)[number];

/** `POST /api/admin/flags`: turn one switch on or off. */
export const SetFlag = z.strictObject({ key: z.enum(FLAG_KEYS), value: z.boolean() });
export type SetFlag = z.infer<typeof SetFlag>;

export type AdminCapPeriod = 'lifetime' | 'monthly' | 'daily';

/** `GET /api/admin/overview`. Amounts in USD, reserved plus settled, as the caps count them. */
export type AdminOverview = {
  spend: {
    category: 'demo' | 'family' | 'testing' | 'reserve';
    caps: { period: AdminCapPeriod; spentUsd: number; capUsd: number }[];
  }[];
  /** Today = the current UTC day, as the daily cap counts it. */
  demoToday: { sessions: number; completions: number; flags: number };
  flags: Record<FlagKey, boolean>;
  /** Prompt-cache hit rate: cache reads over all input tokens (null when no calls in the window). */
  cache: { window: '1h' | '24h'; calls: number; rate: number | null }[];
};

const CATEGORIES = ['demo', 'family', 'testing', 'reserve'] as const;

/**
 * `GET /api/admin/traces?…` (F78): every filter optional, all AND-ed. `session` is a guest session or
 * a playthrough id; `error` is an error code (`api_529`), or `any` for every failed call.
 */
export const TraceSearch = z.strictObject({
  turn: z.uuid().optional(),
  session: z.uuid().optional(),
  category: z.enum(CATEGORIES).optional(),
  error: z
    .string()
    .regex(/^[a-z0-9_:.-]{1,40}$/)
    .optional(),
});
export type TraceSearch = z.infer<typeof TraceSearch>;

/** One `llm_calls` row as /admin shows it: ids, numbers and codes; tool names, never arguments. */
export type AdminTrace = {
  id: string;
  createdAt: string;
  category: (typeof CATEGORIES)[number];
  purpose: string;
  model: string;
  turnId: string | null;
  generationRunId: string | null;
  evalRunId: string | null;
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  ttftMs: number | null;
  totalMs: number | null;
  stopReason: string | null;
  error: string | null;
  tools: string[];
  rejections: { tool: string; code: string }[];
  verdicts: { stage: string; verdict: string }[];
  retrievedFacts: number;
};
/** At most this many traces per search, newest first. */
export const TRACE_LIMIT = 50;

/** `GET /api/admin/generation-runs`: the newest runs, library and family alike. */
export type AdminRunRow = {
  id: string;
  /** `reserve` = the library (admin), `family` = a family's own. */
  category: (typeof CATEGORIES)[number];
  status: 'running' | 'rejected' | 'paused' | 'failed' | 'expanded' | 'stored';
  costUsd: number;
  createdAt: string;
  finishedAt: string | null;
  steps: number;
  /** The last step's error code, if it had one. */
  error: string | null;
};

/** `GET /api/admin/invites`: every invite, newest first (hashes stay in the database). */
export type AdminInviteRow = {
  id: string;
  /** null = a new family; else the family a second parent joins, by its parents' emails. */
  family: { id: string; members: string[] } | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  status: 'pending' | 'used' | 'expired';
};
