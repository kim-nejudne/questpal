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
};
