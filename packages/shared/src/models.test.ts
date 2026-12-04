import { describe, expect, it } from 'vitest';
import { costOf, MODELS } from './models.js';

const usage = (input: number, cacheWrite: number, cacheRead: number, output: number) => ({
  input_tokens: input,
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
  output_tokens: output,
});

// Spec §12.2's per-unit tables, line by line.
describe('costOf reproduces the §12.2 examples', () => {
  it('family DM call on Opus: $0.0126', () => {
    expect(costOf(usage(0, 0, 15_500, 0), MODELS.opus)).toBeCloseTo(0.0031, 10);
    expect(costOf(usage(0, 1000, 0, 0), MODELS.opus)).toBeCloseTo(0.005, 10);
    expect(costOf(usage(500, 0, 0, 0), MODELS.opus)).toBeCloseTo(0.002, 10);
    expect(costOf(usage(0, 0, 0, 125), MODELS.opus)).toBeCloseTo(0.0025, 10);
    expect(costOf(usage(500, 1000, 15_500, 125), MODELS.opus)).toBeCloseTo(0.0126, 10);
  });

  it('family cache rewrite after a break: 16K written ≈ $0.08', () => {
    expect(costOf(usage(0, 16_000, 0, 0), MODELS.opus)).toBeCloseTo(0.08, 10);
  });

  it('demo DM call on Sonnet: $0.00575, shown as $0.0058', () => {
    expect(costOf(usage(0, 0, 10_000, 0), MODELS.sonnet)).toBeCloseTo(0.001, 10);
    expect(costOf(usage(0, 1000, 0, 0), MODELS.sonnet)).toBeCloseTo(0.0025, 10);
    expect(costOf(usage(500, 0, 0, 0), MODELS.sonnet)).toBeCloseTo(0.001, 10);
    expect(costOf(usage(0, 0, 0, 125), MODELS.sonnet)).toBeCloseTo(0.00125, 10);
    expect(costOf(usage(500, 1000, 10_000, 125), MODELS.sonnet)).toBeCloseTo(0.00575, 10);
  });

  it('generation: outline $0.04, first expansion $0.22, Haiku review $0.002', () => {
    expect(costOf(usage(3000, 0, 0, 1500), MODELS.opus)).toBeCloseTo(0.042, 10);
    expect(costOf(usage(3000, 9000, 0, 8000), MODELS.opus)).toBeCloseTo(0.217, 10);
    expect(costOf(usage(0, 0, 9000, 0), MODELS.opus)).toBeCloseTo(0.0018, 10);
    expect(costOf(usage(12_000, 0, 0, 1000), MODELS.haiku)).toBeCloseTo(0.0017, 10);
  });

  it('treats null cache fields (as the SDK sends them) as zero', () => {
    expect(
      costOf(
        {
          input_tokens: 1000,
          output_tokens: 100,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
        },
        MODELS.haiku,
      ),
    ).toBeCloseTo(0.00015, 12);
  });
});
