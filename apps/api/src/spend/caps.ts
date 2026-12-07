import type { SpendCategory } from '../db/schema.js';
import { CAPS as SHARED_CAPS, type SpendCap } from '@questpal/shared';

/** Hard caps in USD, from packages/shared (the landing prints them); typed so every category has one. */
export const CAPS: Record<SpendCategory, SpendCap> = SHARED_CAPS;

/** The family DM runs on Opus until family spend reaches this, then on Sonnet (§7.1). */
export const FAMILY_OPUS_LIMIT = 20;
/** Family generation and repair are blocked when less than this is left (§7.1, §12.3). */
export const FAMILY_GENERATION_FLOOR = 1;

/** Reservations older than this are settled at their reserved amount (§9.3). */
export const STALE_AFTER_MS = 5 * 60_000;
