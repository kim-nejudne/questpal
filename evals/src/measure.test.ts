import { MEASUREMENTS, MODELS, type EvalLogs, type EvalRunIngest } from '@questpal/shared';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { main, type CliDeps } from './cli.js';
import {
  balanceMeasures,
  cachingMeasures,
  generationMeasures,
  loadLogsFixture,
  ragMeasures,
  rollingSummaryMeasures,
  roundsMeasures,
  streamingMeasures,
} from './measure.js';
import type { MemoryResult } from './memory.js';

function deps(env: CliDeps['env'] = {}, fetch: CliDeps['fetch'] = vi.fn()) {
  const lines: string[] = [];
  const outDir = mkdtempSync(join(tmpdir(), 'evals-measure-'));
  return { env: { GITHUB_SHA: 'abc1234', ...env }, fetch, log: (l: string) => lines.push(l), outDir, lines }; // prettier-ignore
}
const INGEST = { EVAL_INGEST_URL: 'http://ingest.invalid', EVAL_INGEST_TOKEN: 'test-token' };
const fixture = loadLogsFixture();
const none: EvalLogs = {
  days: 30,
  dm: null,
  caching: { sessions: 0, usd: 0, uncachedUsd: 0 },
  rounds: { rounds: 0, messages: 0, dmCalls: 0 },
  streaming: { calls: 0, ttftMs: null, totalMs: null },
  generation: { runs: 0, firstTry: 0, repaired: 0 },
  balance: { campaigns: 0, encounters: 0, before: 0, after: 0 },
};

describe('§8 log measures on the fixture', () => {
  it('prompt caching: $ per demo session with every input token at the base price, then as charged', () => {
    expect(cachingMeasures(fixture)).toEqual({ 'usd-per-session': { before: 0.45, after: 0.16, n: 12 } }); // prettier-ignore
  });

  it('gathered rounds: one DM turn per message would make messages × calls-per-turn calls a round', () => {
    // 52 calls over 40 rounds = 1.3 a round; 96 messages = 2.4 a round, each its own 1.3-call turn.
    const m = roundsMeasures(fixture) as Record<string, { before: number; after: number; n: number }>; // prettier-ignore
    expect(m['calls-per-round']!.after).toBeCloseTo(1.3, 10);
    expect(m['calls-per-round']!.before).toBeCloseTo(2.4 * 1.3, 10);
    expect(m['calls-per-round']!.n).toBe(40);
  });

  it('streaming: the wait for the first words is the whole reply without it, the first token with it', () => {
    expect(streamingMeasures(fixture)).toEqual({ wait: { before: 4200, after: 850, n: 300 } });
  });

  it('generation repair: valid on the first try, then after repair', () => {
    expect(generationMeasures(fixture)).toEqual({ valid: { before: 2 / 6, after: 5 / 6, n: 6 } });
  });

  it('balance: encounters in target as generated, then after the auto-tune', () => {
    expect(balanceMeasures(fixture)).toEqual({ 'in-target': { before: 29 / 42, after: 40 / 42, n: 42 } }); // prettier-ignore
  });

  it('with no data in the window each says why instead of posting zeros', () => {
    for (const f of [
      cachingMeasures,
      roundsMeasures,
      streamingMeasures,
      generationMeasures,
      balanceMeasures,
    ])
      // prettier-ignore
      expect(f(none)).toMatch(/^no .* in the last 30 days$/);
  });
});

describe('§8 measures from code', () => {
  it("rolling summary: full history grows with every round, summary + 8 rounds doesn't", () => {
    const m = rollingSummaryMeasures();
    expect(Object.keys(m)).toEqual(['tokens-20', 'tokens-40', 'tokens-60']);
    const [t20, t40, t60] = Object.values(m);
    expect(t20!.after).toBe(t40!.after);
    expect(t40!.after).toBe(t60!.after);
    // Each round adds the same tokens before, so 20 more rounds add the same amount twice.
    expect(t60!.before! - t40!.before!).toBe(t40!.before! - t20!.before!);
    expect(t40!.before! - t20!.before!).toBeGreaterThan(0);
    expect(t20!.after).toBeLessThan(t20!.before!);
  });

  it('RAG: tokens per size, recall where §11.2 gates it, and where RAG takes over', () => {
    const r = (sessions: number, allTokens: number, blockTokens: number, recall: number): MemoryResult => ({ sessions, facts: 0, questions: 20, hits: recall * 20, recall, allTokens, blockTokens, mode: 'top', missed: [] }); // prettier-ignore
    expect(
      ragMeasures([r(5, 1500, 1500, 1), r(30, 9000, 800, 0.95), r(100, 30000, 1300, 0.9)]),
    ).toEqual({
      'tokens-5': { before: 1500, after: 1500, n: 20 },
      'tokens-30': { before: 9000, after: 800, n: 20 },
      'recall-30': { before: 1, after: 0.95, n: 20 },
      'tokens-100': { before: 30000, after: 1300, n: 20 },
      'recall-100': { before: 1, after: 0.9, n: 20 },
      crossover: { before: null, after: 20, n: 100 }, // 6,000 tokens at 300 a session
    });
  });
});

describe('pnpm eval measure-<row>', () => {
  it(
    'every $0 row runs in fake mode on fixtures for $0, posts nothing, and writes its before/after',
    { timeout: 120_000 },
    async () => {
      for (const id of Object.keys(MEASUREMENTS)) {
        const d = deps();
        expect(await main([`measure-${id}`], d), d.lines.join('\n')).toBe(0);
        expect(d.fetch).not.toHaveBeenCalled();
        const [file] = readdirSync(d.outDir);
        const out = JSON.parse(readFileSync(join(d.outDir, file!), 'utf8')) as EvalRunIngest;
        expect(out).toMatchObject({ suite: `measure-${id}`, costUsd: 0, scores: {} });
        expect(Object.keys(out.measures!).sort()).toEqual(Object.keys(MEASUREMENTS[id as keyof typeof MEASUREMENTS].metrics).sort()); // prettier-ignore
      }
    },
  );

  it('live: reads the logs with the eval token, needs no Anthropic key or ledger, and posts the before/after', async () => {
    const posted: unknown[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token');
      if (url.endsWith('/ledger')) throw new Error('a $0 row has nothing to reserve');
      if (url.endsWith('/logs')) return Response.json({ ...fixture, dm: { model: MODELS.opus, promptHash: 'd'.repeat(64) } }); // prettier-ignore
      posted.push(JSON.parse(String(init?.body)));
      return Response.json({ id: 'x' }, { status: 201 });
    }) as unknown as typeof globalThis.fetch;
    const d = deps(INGEST, fetch);
    expect(await main(['measure-streaming', '--mode', 'live'], d), d.lines.join('\n')).toBe(0);
    // The run describes the newest DM call's model and prompt.
    expect(posted).toEqual([
      { suite: 'measure-streaming', model: MODELS.opus, promptHash: 'd'.repeat(64), scores: {}, costUsd: 0, gitSha: 'abc1234', measures: { wait: { before: 4200, after: 850, n: 300 } } }, // prettier-ignore
    ]);
  });

  it('live with unreadable or empty logs: inconclusive (exit 2), nothing posted', async () => {
    for (const logs of [
      new Response('', { status: 500 }),
      Response.json({ days: 30 }),
      Response.json(none),
    ]) {
      // prettier-ignore
      const fetch = vi.fn(async (url: string) => (url.endsWith('/ledger') ? Response.json({ spentUsd: 0, capUsd: 19 }) : logs.clone())) as unknown as typeof globalThis.fetch; // prettier-ignore
      const d = deps(INGEST, fetch);
      expect(await main(['measure-caching', '--mode', 'live'], d)).toBe(2);
      expect(fetch).toHaveBeenCalledOnce(); // the logs; no post
      expect(d.lines.join('\n')).toContain('Inconclusive');
    }
  });

  it(
    'live RAG with failed embeddings: inconclusive, nothing posted over the last good run',
    { timeout: 60_000 },
    async () => {
      const realFetch = globalThis.fetch;
      // Voyage answers 500 to every embedding call; the ingest records any post.
      globalThis.fetch = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch; // prettier-ignore
      try {
        const ingest = vi.fn(async () => Response.json({ spentUsd: 0, capUsd: 19 })) as unknown as typeof fetch; // prettier-ignore
        const d = deps({ ...INGEST, VOYAGE_API_KEY: 'test-voyage-key' }, ingest);
        expect(await main(['measure-rag', '--mode', 'live'], d)).toBe(2);
        expect(d.lines.join('\n')).toMatch(/Inconclusive: \d+ call\(s\) failed\. Nothing posted/);
        expect(vi.mocked(ingest).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(
          false,
        );
      } finally {
        globalThis.fetch = realFetch;
      }
    },
  );

  it('live without the ingest settings, an unknown row or --smoke: exit 2', async () => {
    const d = deps();
    expect(await main(['measure-streaming', '--mode', 'live'], d)).toBe(2);
    expect(d.lines.join('\n')).toContain('Live mode needs EVAL_INGEST_URL and EVAL_INGEST_TOKEN');
    expect(await main(['measure-vibes'], deps())).toBe(2);
    expect(await main(['measure-streaming', '--smoke'], deps())).toBe(2);
  });
});
