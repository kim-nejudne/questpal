// Hard caps in USD (spec §9.3, §12.3). Shared so the landing prints the same numbers the API enforces.
// SPEC-QUESTION: DECISIONS 37 (UTC calendar days and months; the reserve split; the Opus limit covers the family DM only).
export interface SpendCap {
  lifetime: number;
  monthly?: number;
  daily?: number;
  perSession?: number;
}

export const CAPS: Record<'demo' | 'family' | 'testing' | 'reserve', SpendCap> = {
  demo: { lifetime: 45, monthly: 7.5, daily: 1.5, perSession: 0.3 },
  family: { lifetime: 25 },
  testing: { lifetime: 19 },
  // The reserve's $3 offline-generation sub-cap; its other $7 moves only by manual admin transfer.
  reserve: { lifetime: 3 },
};
