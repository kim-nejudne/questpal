// The memory/RAG suite (F71): the committed memories, recall@8 in fake mode ($0, the hash embedding),
// a failed Voyage call making the run inconclusive, and both ways of making the memories.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EmbeddingService } from '../../apps/api/src/memory/embedding.service.js';
import { main } from './cli.js';
import {
  generateMemory,
  genRequest,
  loadMemories,
  MemoryFixture,
  memoryScores,
  parseGenBatch,
  runMemory,
  templateMemory,
  type MemoryResult,
} from './memory.js';
import { openPipeline } from './run.js';

const fake = () => new EmbeddingService({ mode: 'fake' });

describe('the committed memories', () => {
  it('hold 5, 30 and 100 sessions with 20 answerable questions each (60)', () => {
    const memories = loadMemories();
    expect(memories.map((m) => m.sessions.length)).toEqual([5, 30, 100]);
    expect(memories.map((m) => m.questions.length)).toEqual([20, 20, 20]);
  });

  it('rejects a question whose answer is pinned or missing', () => {
    const m = templateMemory(5, 2);
    const pinned = m.sessions.findIndex((s) => s.facts.some((f) => f.kind === 'promise' || f.kind === 'unfinished')); // prettier-ignore
    const fact = m.sessions[pinned]!.facts.findIndex((f) => f.kind === 'promise' || f.kind === 'unfinished'); // prettier-ignore
    expect(MemoryFixture.safeParse({ ...m, questions: [{ question: 'x', session: pinned + 1, fact }] }).success).toBe(false); // prettier-ignore
    expect(MemoryFixture.safeParse({ ...m, questions: [{ question: 'x', session: 6, fact: 0 }] }).success).toBe(false); // prettier-ignore
    expect(MemoryFixture.safeParse(m).success).toBe(true);
  });
});

describe('recall@8 in fake mode', () => {
  it('runs the 60 questions through MemoryService: all memory at 5 sessions, RAG at 30 and 100', async () => {
    const { results, failedEmbeds } = await runMemory(loadMemories(), fake());
    expect(failedEmbeds).toBe(0);
    expect(results.map((r) => [r.sessions, r.mode, r.questions])).toEqual([[5, 'all', 20], [30, 'top', 20], [100, 'top', 20]]); // prettier-ignore
    expect(results[0]!.recall).toBe(1);
    for (const r of results.slice(1)) {
      expect(r.allTokens).toBeGreaterThan(6000);
      expect(r.blockTokens).toBeLessThan(r.allTokens);
      expect(r.hits + r.missed.length).toBe(r.questions);
    }
  }, 60_000); // a fresh PGlite plus 60 questions: past the 5 s default on a loaded CI runner

  it('scores the lower of the 30- and 100-session recalls against 90%', () => {
    const r = (sessions: number, recall: number) => ({ sessions, recall, questions: 20 }) as MemoryResult; // prettier-ignore
    expect(memoryScores([r(5, 0), r(30, 0.95), r(100, 0.9)])['rag-recall']).toEqual({ value: 0.9, n: 40, ok: true }); // prettier-ignore
    expect(memoryScores([r(5, 1), r(30, 1), r(100, 0.85)])['rag-recall'].ok).toBe(false);
  });

  it('counts a failed Voyage call, so a live run with one is inconclusive', async () => {
    const down = new EmbeddingService({ mode: 'live', apiKey: 'test', fetch: async () => new Response('', { status: 429 }) }); // prettier-ignore
    const { results, failedEmbeds } = await runMemory([templateMemory(30, 3)], down);
    expect(failedEmbeds).toBeGreaterThan(0);
    expect(results[0]!.mode).toBe('top'); // full-text only, still measured
  });
});

describe('making the memories', () => {
  it('the template stand-in is deterministic and valid', () => {
    expect(templateMemory(30)).toEqual(templateMemory(30));
    const m = MemoryFixture.parse(templateMemory(100));
    expect(m.questions).toHaveLength(20);
    // Each question has one answer: no two questions share a fact.
    expect(new Set(m.questions.map((q) => `${q.session}:${q.fact}`)).size).toBe(20);
  });

  it('asks Haiku per batch with the facts so far, and drops a question about a pinned fact', async () => {
    const pipeline = await openPipeline({ mode: 'fake', priorUsd: 0 });
    try {
      const m = await generateMemory(pipeline.llm, 5, 2);
      expect(m).not.toBeNull();
      expect(MemoryFixture.parse(m)).toMatchObject({ source: 'haiku', questions: [{ session: 1, fact: 0 }, { session: 5, fact: 1 }] }); // prettier-ignore
      expect(m!.sessions).toHaveLength(5);
      // A canned reply for sessions 1–5 can't be sessions 6–10: the batch fails twice and nothing is written.
      expect(await generateMemory(pipeline.llm, 10, 2)).toBeNull();
    } finally {
      await pipeline.close();
    }
    expect(genRequest(30, 6, 5, 3, ['A fact.'])).toContain('Write sessions 6 to 10');
    expect(parseGenBatch('not json', 1, 5, 1)).toBeNull();
  });
});

describe('pnpm eval memory', () => {
  it('runs in fake mode for $0 with no key or network, results without question text', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'evals-'));
    const fetch = vi.fn();
    const code = await main(['memory'], { env: { GITHUB_SHA: 'abc1234' }, fetch, log: () => {}, outDir }); // prettier-ignore
    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    const [file] = readdirSync(outDir);
    const out = JSON.parse(readFileSync(join(outDir, file!), 'utf8'));
    expect(out).toMatchObject({ suite: 'memory', costUsd: 0, scores: { 'rag-recall': { n: 40 } } });
    expect(JSON.stringify(out)).not.toContain(loadMemories()[1]!.questions[0]!.question);
  });

  it('live needs the Voyage key, not the Anthropic one, and reads the ledger before running', async () => {
    const lines: string[] = [];
    const ingest = { EVAL_INGEST_URL: 'https://ingest.test', EVAL_INGEST_TOKEN: 't'.repeat(32), GITHUB_SHA: 'abc1234' }; // prettier-ignore
    const opts = { fetch: vi.fn(), log: (l: string) => lines.push(l), outDir: tmpdir() };
    expect(await main(['memory', '--mode', 'live'], { ...opts, env: { ...ingest, ANTHROPIC_API_KEY_TESTING: 'test-anthropic-key' } })).toBe(2); // prettier-ignore
    expect(lines.at(-1)).toMatch(/needs VOYAGE_API_KEY/);
    expect(opts.fetch).not.toHaveBeenCalled();
    // With the key, an unreadable ledger refuses the run before anything is embedded.
    const fetch = vi.fn(async () => new Response('', { status: 500 }));
    expect(await main(['memory', '--mode', 'live'], { ...opts, fetch, env: { ...ingest, VOYAGE_API_KEY: 'test-voyage-key' } })).toBe(3); // prettier-ignore
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
