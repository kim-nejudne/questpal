import type { SpendCategory } from '../db/schema.js';

// Hard caps in USD (spec §9.3, §12.3).
// SPEC-QUESTION: DECISIONS 37 (UTC calendar days and months; the reserve split; the Opus limit covers the family DM only).
export const CAPS: Record<
  SpendCategory,
  { lifetime: number; monthly?: number; daily?: number; perSession?: number }
> = {
  demo: { lifetime: 45, monthly: 7.5, daily: 1.5, perSession: 0.3 },
  family: { lifetime: 25 },
  testing: { lifetime: 19 },
  // The reserve's $3 offline-generation sub-cap; its other $7 moves only by manual admin transfer.
  reserve: { lifetime: 3 },
};

/** The family DM runs on Opus until family spend reaches this, then on Sonnet (§7.1). */
export const FAMILY_OPUS_LIMIT = 20;
/** Family generation and repair are blocked when less than this is left (§7.1, §12.3). */
export const FAMILY_GENERATION_FLOOR = 1;

/** Reservations older than this are settled at their reserved amount (§9.3). */
export const STALE_AFTER_MS = 5 * 60_000;
