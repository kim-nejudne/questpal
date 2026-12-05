import type {
  AgeGroupId,
  ArchetypeId,
  AvatarId,
  GenerationStep,
  ModelId,
  Stat,
  Strictness,
  Visibility,
} from '@questpal/shared';
import type { MemoryKind, MoveState } from '@questpal/rules';
import {
  bigint,
  bigserial,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  unique,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** A turn's memory block (§7.8): everything, or the threshold's selection; for the 🔧 panel. */
export type MemoryMode = { mode: 'all' | 'top'; tokens: number; facts: number; total: number };

// Kill switches (spec §6, §9.5). Seeded off by the first migration; FlagsService reads them.
// Kept here, not imported from @questpal/shared, so drizzle-kit loads no workspace package at
// run time; packages/shared/src/admin.ts repeats it and the admin module checks they match.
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

// ---- Families (spec §6, §4.3, F53). A parent account comes only from a single-use invite; deleting a
// family cascades through its members, invites, campaigns, playthroughs and generation runs.
export const families = pgTable('families', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
});

// One family per user (the primary key); a second parent joins by an invite naming the family.
export const familyMembers = pgTable(
  'family_members',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('family_members_family_idx').on(t.familyId)],
);

// `token_hash` is the SHA-256 of the link's token, never the token. `family_id` null = a new family.
export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  familyId: uuid('family_id').references(() => families.id, { onDelete: 'cascade' }),
  expiresAt: at('expires_at').notNull(),
  usedAt: at('used_at'),
  createdAt: at('created_at').notNull().defaultNow(),
});

// ---- Family dashboard (spec §4.3, §10.2, F54). One settings row per family, made on first read.
// `pin_fails` and `pin_locked_until` are the PIN's lockout (5 wrong tries lock 5 minutes);
// `voice_notice_at` is when a parent read the one-time voice notice (§10.4).
export const parentSettings = pgTable('parent_settings', {
  familyId: uuid('family_id')
    .primaryKey()
    .references(() => families.id, { onDelete: 'cascade' }),
  pinHash: text('pin_hash'),
  pinFails: integer('pin_fails').notNull().default(0),
  pinLockedUntil: at('pin_locked_until'),
  sessionLimitMin: integer('session_limit_min').default(45), // null = off
  tableReadAloud: boolean('table_read_aloud').notNull().default(true),
  voiceNoticeAt: at('voice_notice_at'),
});

// Only these fields: no birthday, photo, email or free text (§6, G2).
export const kidProfiles = pgTable(
  'kid_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => families.id, { onDelete: 'cascade' }),
    nickname: text('nickname').notNull(),
    ageGroup: text('age_group').$type<AgeGroupId>().notNull(),
    avatarId: text('avatar_id').$type<AvatarId>().notNull(),
    strictness: text('strictness').$type<Strictness>().notNull().default('standard'),
    micEnabled: boolean('mic_enabled').notNull().default(false),
    realDice: boolean('real_dice').notNull().default(false),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('kid_profiles_family_idx').on(t.familyId)],
);

// ---- Play (spec §6, F18). Deleting a campaign or playthrough cascades through everything below it.
// `tables` arrives with a later feature, so `table_id` is a plain column here; that feature adds the
// foreign key (DECISIONS 41). `family_id` references `families` since F53, `kid_profile_id` since F54.
const fk = { onDelete: 'cascade' } as const;

export const CAMPAIGN_STATUSES = ['draft', 'approved', 'archived'] as const;
export const campaigns = pgTable('campaigns', {
  id: uuid('id').primaryKey().defaultRandom(),
  familyId: uuid('family_id').references(() => families.id, fk), // null = library
  // Library campaigns' `meta.id` (e.g. `test-oneshot`): how seeds and the demo name them.
  slug: text('slug').unique(),
  title: text('title').notNull(),
  themeId: text('theme_id').notNull(),
  status: text('status', { enum: CAMPAIGN_STATUSES }).notNull().default('draft'),
  createdAt: at('created_at').notNull().defaultNow(),
});

export const campaignVersions = pgTable(
  'campaign_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, fk),
    version: integer('version').notNull(),
    json: jsonb('json').notNull(), // a Campaign (packages/shared), parsed on load
    tokenCount: integer('token_count').notNull().default(0),
    inputHash: text('input_hash'),
    frozen: boolean('frozen').notNull().default(false), // set when a playthrough starts (H7)
    approvedBy: text('approved_by'),
    approvedAt: at('approved_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [unique('campaign_versions_campaign_version_key').on(t.campaignId, t.version)],
);

// Deleted after 30 days (C3); its playthrough goes with it.
export const guestSessions = pgTable(
  'guest_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    oneShotId: text('one_shot_id').notNull(),
    ageGroup: text('age_group').$type<AgeGroupId>().notNull(),
    ipHash: text('ip_hash'),
    deviceClass: text('device_class'),
    turnsUsed: integer('turns_used').notNull().default(0),
    costUsd: usd('cost_usd').notNull().default(0),
    strikes: integer('strikes').notNull().default(0),
    status: text('status', { enum: ['active', 'ended'] })
      .notNull()
      .default('active'),
    createdAt: at('created_at').notNull().defaultNow(),
    // Start and each turn; the ≤8 concurrent sessions are the active ones seen lately (DECISIONS 54).
    lastActiveAt: at('last_active_at').notNull().defaultNow(),
  },
  (t) => [
    index('guest_sessions_created_idx').on(t.createdAt),
    index('guest_sessions_ip_hash_idx').on(t.ipHash),
  ],
);

// §9.6: the daily-rotating salt of the guest IP hash. Only today's row is kept (UTC day).
export const ipSalts = pgTable('ip_salts', {
  day: text('day').primaryKey(), // YYYY-MM-DD
  salt: text('salt').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
});

export const playthroughs = pgTable('playthroughs', {
  id: uuid('id').primaryKey().defaultRandom(),
  campaignVersionId: uuid('campaign_version_id')
    .notNull()
    .references(() => campaignVersions.id, fk),
  familyId: uuid('family_id').references(() => families.id, fk),
  guestSessionId: uuid('guest_session_id').references(() => guestSessions.id, fk),
  status: text('status', { enum: ['active', 'finished'] })
    .notNull()
    .default('active'),
  chapterId: text('chapter_id').notNull(),
  locationId: text('location_id').notNull(),
  // The ≤400-token rolling summary of this playthrough's first `summarized_turns` turns (§7.12,
  // DECISIONS 44). The demo's, which has no table; family play keeps one per session on `tables`.
  rollingSummary: text('rolling_summary'),
  summarizedTurns: integer('summarized_turns').notNull().default(0),
  createdAt: at('created_at').notNull().defaultNow(),
});

// A read model of the engine's heroes, rewritten after every applied command.
export const heroes = pgTable(
  'heroes',
  {
    id: uuid('id').primaryKey().defaultRandom(), // also the hero's id in the game state
    playthroughId: uuid('playthrough_id')
      .notNull()
      .references(() => playthroughs.id, fk),
    kidProfileId: uuid('kid_profile_id').references(() => kidProfiles.id, fk),
    isCompanion: boolean('is_companion').notNull().default(false),
    archetype: text('archetype').$type<ArchetypeId>().notNull(),
    name: text('name').notNull(),
    look: text('look'),
    petName: text('pet_name'),
    // The table seat a kid made this hero at (F64); null for a companion or a hero made elsewhere.
    seatNo: integer('seat_no'),
    level: integer('level').notNull(),
    stats: jsonb('stats').$type<Record<Stat, number>>().notNull(),
    hpMax: integer('hp_max').notNull(),
    hpNow: integer('hp_now').notNull(),
    defense: integer('defense').notNull(),
    gold: integer('gold').notNull(),
    tokens: integer('tokens').notNull(),
    moveUses: jsonb('move_uses').$type<MoveState[]>().notNull(),
    knockedOut: boolean('knocked_out').notNull(),
  },
  (t) => [index('heroes_playthrough_idx').on(t.playthroughId)],
);

export const heroItems = pgTable(
  'hero_items',
  {
    heroId: uuid('hero_id')
      .notNull()
      .references(() => heroes.id, fk),
    itemId: text('item_id').notNull(), // from the campaign catalog only
    qty: integer('qty').notNull(),
  },
  (t) => [primaryKey({ columns: [t.heroId, t.itemId] })],
);

// One play session of a family playthrough on its table device (spec §4.5, §6; DECISIONS 77). Only
// the hash of the QR's join token is kept; the 4-letter code is unique among tables still open.
export const TABLE_STATUSES = ['lobby', 'playing', 'ended'] as const;
export const tables = pgTable(
  'tables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    playthroughId: uuid('playthrough_id')
      .notNull()
      .references(() => playthroughs.id, fk),
    code: text('code').notNull(),
    joinTokenHash: text('join_token_hash').notNull(),
    status: text('status', { enum: TABLE_STATUSES }).notNull().default('lobby'),
    sessionNo: integer('session_no').notNull(),
    startedAt: at('started_at').notNull().defaultNow(),
    endedAt: at('ended_at'),
    // Family play's per-session rolling summary (§7.12); the demo keeps its own on `playthroughs`.
    rollingSummary: text('rolling_summary'),
    spotlightCounts: jsonb('spotlight_counts').$type<Record<string, number>>().notNull().default({}), // prettier-ignore
    // A real-world worry paused play (F67, §10.1): no rounds until a grown-up resumes, even after a restart.
    pausedAt: at('paused_at'),
  },
  (t) => [
    uniqueIndex('tables_open_code_key')
      .on(t.code)
      .where(sql`${t.status} <> 'ended'`),
    uniqueIndex('tables_open_playthrough_key').on(t.playthroughId).where(sql`${t.status} <> 'ended'`), // prettier-ignore
  ],
);

// A kid device's place at a table (E6). `seat_no` is 1–4 in party order; `hero_id` stays empty on a
// new playthrough until the seat makes its hero (F64). Only the seat token's hash is kept.
export const seats = pgTable(
  'seats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tableId: uuid('table_id')
      .notNull()
      .references(() => tables.id, fk),
    seatNo: integer('seat_no').notNull(),
    heroId: uuid('hero_id').references(() => heroes.id, fk),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: at('expires_at').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [unique('seats_table_seat_key').on(t.tableId, t.seatNo)],
);

// The engine state without its campaign (that lives in campaign_versions), as of event `event_seq`.
export const gameState = pgTable('game_state', {
  playthroughId: uuid('playthrough_id')
    .primaryKey()
    .references(() => playthroughs.id, fk),
  state: jsonb('state').notNull(),
  eventSeq: integer('event_seq').notNull(),
});

// The event log. `seq` counts 1, 2, 3… per playthrough with no gaps (the unique key enforces it);
// `id` is global for SSE's Last-Event-ID. `game_started` and `command` rows are DM-only and are what
// rebuild() replays; the engine's own events follow each command (DECISIONS 41).
export const events = pgTable(
  'events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tableId: uuid('table_id').references(() => tables.id, fk),
    playthroughId: uuid('playthrough_id')
      .notNull()
      .references(() => playthroughs.id, fk),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    visibility: text('visibility').$type<Visibility>().notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('events_playthrough_seq_key').on(t.playthroughId, t.seq),
    index('events_table_idx').on(t.tableId),
  ],
);

// The transcript. `playthrough_id` is not in §6's list: demo turns have no table (DECISIONS 41).
export const turns = pgTable(
  'turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tableId: uuid('table_id').references(() => tables.id, fk),
    playthroughId: uuid('playthrough_id')
      .notNull()
      .references(() => playthroughs.id, fk),
    roundNo: integer('round_no').notNull(),
    mode: text('mode').notNull(),
    actions: jsonb('actions').notNull(),
    narration: text('narration'),
    choices: jsonb('choices'),
    safetyVerdict: text('safety_verdict'),
    promptHash: text('prompt_hash'),
    // The turn's memory block (F70): its RAG mode for the 🔧 panel; the fact ids are on its DM calls.
    memory: jsonb('memory').$type<MemoryMode>(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('turns_playthrough_idx').on(t.playthroughId, t.roundNo)],
);

// §6/§10.1: one row per blocked input (and, from F34, failed output). Codes only: `details` never
// holds player or model text, so blocked personal info is kept only as its verdict (§7.10).
// `ref` is split into typed columns (DECISIONS 55); a guest's flags go with its session (§9.6).
export const safetyFlags = pgTable(
  'safety_flags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guestSessionId: uuid('guest_session_id').references(() => guestSessions.id, fk),
    // A family table's flag (F67): the parent sees it with the playthrough, and it goes with it.
    playthroughId: uuid('playthrough_id').references(() => playthroughs.id, fk),
    turnId: uuid('turn_id'),
    kind: text('kind', { enum: ['input', 'name', 'output'] }).notNull(),
    verdict: text('verdict').notNull(),
    details: jsonb('details').$type<{ stage: 'code' | 'classifier' | 'output'; rule?: string; llmCallId?: string; heroId?: string }>(), // prettier-ignore
    reviewedAt: at('reviewed_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('safety_flags_guest_idx').on(t.guestSessionId),
    index('safety_flags_playthrough_idx').on(t.playthroughId),
    index('safety_flags_created_idx').on(t.createdAt),
  ],
);

// §4.7/§7.8: one per ended session that had turns, from the Haiku recap call (F69). `kid_recap` is
// null when it failed its output check: only checked text reaches kids. `embedding`: the parent
// log's (F70), null when Voyage was unreachable at write time.
export const sessionRecaps = pgTable(
  'session_recaps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    playthroughId: uuid('playthrough_id')
      .notNull()
      .references(() => playthroughs.id, fk),
    sessionNo: integer('session_no').notNull(),
    kidRecap: text('kid_recap'),
    parentLog: text('parent_log').notNull(),
    embedding: vector('embedding', { dimensions: 512 }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [unique('session_recaps_session_key').on(t.playthroughId, t.sessionNo)],
);

// §7.8: atomic facts for later sessions, from the recap call and the DM's `remember` (F69). DM-side
// text: never sent to players. Pinned: open promises and unfinished business. F70: `embedding` (null
// when Voyage was unreachable at write time) and `tsv` for the hybrid search.
export const memoryFacts = pgTable(
  'memory_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    playthroughId: uuid('playthrough_id')
      .notNull()
      .references(() => playthroughs.id, fk),
    kind: text('kind').$type<MemoryKind>().notNull(),
    text: text('text').notNull(),
    entityIds: text('entity_ids').array().notNull(),
    sessionNo: integer('session_no').notNull(),
    pinned: boolean('pinned').notNull().default(false),
    resolvedAt: at('resolved_at'),
    embedding: vector('embedding', { dimensions: 512 }),
    tsv: tsvector('tsv').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('english', ${memoryFacts.text})`,
    ),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('memory_facts_playthrough_idx').on(t.playthroughId),
    index('memory_facts_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('memory_facts_tsv_idx').using('gin', t.tsv),
  ],
);

// Better Auth's tables (spec §6; apps/api/src/auth). Keys are Better Auth's field names; ids are its
// own random strings. Sign-up is off: accounts come from the create-admin CLI and, later, invites.
export const USER_ROLES = ['admin', 'parent'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  role: text('role', { enum: USER_ROLES }).notNull().default('parent'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: at('expires_at').notNull(),
    // Left empty: IP tracking is off (DECISIONS 58). Better Auth's schema has the columns.
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('session_user_idx').on(t.userId)],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: at('access_token_expires_at'),
    refreshTokenExpiresAt: at('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'), // a scrypt hash, never the password
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
);

// Setup links: `identifier` holds a hash of the token, never the token itself (DECISIONS 58).
export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

// One row per eval run posted by the runner (spec §6, §11.3): scores per (suite, model, prompt hash)
// for `/lab`. Its cost_usd summed is the testing ledger (DECISIONS 62). No transcript or model text.
export const evalRuns = pgTable(
  'eval_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    suite: text('suite').notNull(),
    model: text('model').$type<ModelId>().notNull(),
    promptHash: text('prompt_hash').notNull(),
    scores: jsonb('scores').$type<Record<string, { value: number; n: number; ok: boolean }>>().notNull(), // prettier-ignore
    costUsd: usd('cost_usd').notNull(),
    gitSha: text('git_sha').notNull(),
    // A `measure-<row>` run's before/after (§8, F79a); null on every other run.
    measures: jsonb('measures').$type<Record<string, { before: number | null; after: number; n: number }>>(), // prettier-ignore
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('eval_runs_suite_model_idx').on(t.suite, t.model, t.createdAt)],
);

// One row per generation pipeline run (spec §6, §7.7): the inputs, every step's trace and the draft so
// far. `inputs` holds the button choices until the gate passes the free text; a blocked request keeps
// only its verdict, never its words or their hash (§7.11, §10.1).
// `family_id` is null for library (admin) runs; a family's runs go with the family (F53).
// `running` until a step ends it (`expanded` once L3 wrote a draft); `stored` once L8 saved the
// campaign version that `campaign_version_id` names.
export const GENERATION_STATUSES = [
  'running',
  'rejected',
  'paused',
  'failed',
  'expanded',
  'stored',
] as const;
export const generationRuns = pgTable(
  'generation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    familyId: uuid('family_id').references(() => families.id, { onDelete: 'cascade' }),
    category: text('category', { enum: SPEND_CATEGORIES }).notNull(),
    campaignVersionId: uuid('campaign_version_id').references(() => campaignVersions.id, {
      onDelete: 'set null',
    }),
    inputs: jsonb('inputs').notNull(),
    inputHash: text('input_hash'), // set with the free text, once the gate passes it
    status: text('status', { enum: GENERATION_STATUSES }).notNull().default('running'),
    steps: jsonb('steps').$type<GenerationStep[]>().notNull().default([]),
    outline: jsonb('outline'),
    draft: jsonb('draft'),
    costUsd: usd('cost_usd').notNull().default(0),
    createdAt: at('created_at').notNull().defaultNow(),
    finishedAt: at('finished_at'),
  },
  (t) => [index('generation_runs_input_hash_idx').on(t.inputHash)],
);
