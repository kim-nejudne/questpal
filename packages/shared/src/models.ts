// Model IDs and prices (spec §7.1, §12.1). The only place either is written down.

export const MODELS = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
} as const;
export type ModelId = (typeof MODELS)[keyof typeof MODELS];

/** USD per million tokens. Anthropic pricing page, read 2026-12-04 (§12.1). Haiku: prompts ≤100K. */
export const PRICES: Record<
  ModelId,
  { input: number; output: number; cacheWrite5m: number; cacheRead: number }
> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite5m: 5, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite5m: 2.5, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheWrite5m: 0.125, cacheRead: 0.01 },
};

/** The SDK's `usage` fields. `input_tokens` excludes cached tokens; the cache fields can be null. */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** USD for one call. Cache writes are priced at the 5-minute TTL, the only one QuestPal uses (§7.9). */
export function costOf(usage: Usage, model: ModelId): number {
  const p = PRICES[model];
  return (
    (usage.input_tokens * p.input +
      (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite5m +
      (usage.cache_read_input_tokens ?? 0) * p.cacheRead +
      usage.output_tokens * p.output) /
    1_000_000
  );
}
