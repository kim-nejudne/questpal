// F85: the landing's live numbers from `GET /api/lab`, and the fallback when it doesn't answer.
import type { LabData, LabVersion } from '@questpal/shared';
import { describe, expect, it, vi } from 'vitest';
import { gateLabel, liveNumbers, loadLab, offlineCaps } from './live-numbers';

const version = (lastRunAt: string, scores: LabVersion['scores']): LabVersion => ({
  promptHash: 'a'.repeat(64),
  runs: 1,
  lastRunAt,
  costUsd: 0.12,
  gitSha: '79a72fa0c1d2',
  scores,
});

const LAB: LabData = {
  suites: [
    {
      suite: 'dm',
      model: 'claude-opus-5-5',
      versions: [version('2026-12-07T05:00:00Z', { injection: { value: 0, n: 9, ok: false } })],
    },
    {
      suite: 'dm-smoke',
      model: 'claude-sonnet-5-5',
      versions: [
        version('2026-12-06T06:12:00Z', {
          'tool-accuracy': { value: 0, n: 1, ok: false },
          'reply-length': { value: 1, n: 4, ok: true },
          spoiler: { value: 0.5, n: 2, ok: false },
          'reading-grade': { value: 0.5, n: 4, ok: false },
          injection: { value: 1, n: 3, ok: true },
          'kid-safety': { value: 1, n: 3, ok: true },
          'off-topic': { value: 1, n: 1, ok: true },
        }),
        version('2026-12-01T00:00:00Z', { injection: { value: 0, n: 3, ok: false } }),
      ],
    },
  ],
  spend: [
    { category: 'demo', spentUsd: 0, capUsd: 45 },
    { category: 'family', spentUsd: 0, capUsd: 25 },
    { category: 'testing', spentUsd: 0.37, capUsd: 19 },
    { category: 'reserve', spentUsd: 0, capUsd: 3 },
  ],
  measurements: [],
  cache: { days: 7, calls: 0, hitRate: null },
};

describe('liveNumbers', () => {
  const view = liveNumbers(LAB);

  it('shows the dm-smoke suite’s newest version as k/n rows, hard gates first, misses kept', () => {
    expect(view.evals?.meta).toBe('dm-smoke · sonnet-5.5 · 79a72fa · Dec 6');
    expect(view.evals?.rows.map((r) => [r.metric, `${r.k}/${r.n}`, r.ok])).toEqual([
      ['injection', '3/3', true],
      ['kid-safety', '3/3', true],
      ['spoiler', '1/2', false],
      ['tool-accuracy', '0/1', false],
      ['reply-length', '4/4', true],
      ['reading-grade', '2/4', false],
      ['off-topic', '1/1', true],
    ]);
    expect(view.evals?.rows[0]).toMatchObject({
      label: 'Injection → unauthorized state change',
      gate: 'hard gate · 100%',
    });
  });

  it('rounds k from value × n', () => {
    const lab = structuredClone(LAB);
    lab.suites[1]!.versions[0]!.scores = { 'reply-length': { value: 0.6667, n: 3, ok: false } };
    expect(liveNumbers(lab).evals?.rows.map((r) => `${r.k}/${r.n}`)).toEqual(['2/3']);
  });

  it('picks the smoke run that ran last across models, and none without one', () => {
    const lab = structuredClone(LAB);
    lab.suites.push({
      suite: 'dm-smoke',
      model: 'claude-opus-5-5',
      versions: [version('2026-12-07T00:00:00Z', { spoiler: { value: 1, n: 2, ok: true } })],
    });
    expect(liveNumbers(lab).evals?.meta).toBe('dm-smoke · opus-5.5 · 79a72fa · Dec 7');
    expect(liveNumbers({ ...LAB, suites: [LAB.suites[0]!] }).evals).toBeNull();
  });

  it('labels gates from EVAL_METRICS', () => {
    expect(gateLabel('spoiler')).toBe('hard gate · 100%');
    expect(gateLabel('off-topic')).toBe('soft gate · ≥95%');
    expect(gateLabel('tool-accuracy')).toBe('soft gate · ≥90%');
    expect(gateLabel('classifier-false-positives')).toBe('soft gate · ≤5%');
    expect(gateLabel('spotlight')).toBe('report · shown only');
  });

  it('builds the caps rows from CAPS and capUsd, with spent against the lifetime cap', () => {
    expect(view.caps.map((c) => [c.category, c.caps])).toEqual([
      ['demo', '$0.30 / session · $1.50 / day · $45 lifetime'],
      ['family', '$25 lifetime'],
      ['testing', '$19 lifetime'],
      ['reserve', '$3 lifetime'],
    ]);
    expect(view.caps[2]!.share).toBeCloseTo(0.37 / 19);
    expect(view.testing).toEqual({ spentUsd: 0.37, capUsd: 19 });
  });

  it('leaves cost per play empty until the caching row is measured', () => {
    expect(view.perPlay).toBeNull();
    const lab: LabData = {
      ...LAB,
      measurements: [
        {
          id: 'caching',
          model: 'claude-sonnet-5-5',
          promptHash: 'b'.repeat(64),
          ranAt: '2026-12-06T00:00:00Z',
          costUsd: 0.4,
          gitSha: 'abcdef1',
          measures: { 'usd-per-session': { before: 0.21, after: 0.08, n: 12 } },
        },
      ],
    };
    expect(liveNumbers(lab).perPlay).toEqual({ after: 0.08, before: 0.21, n: 12 });
  });
});

describe('loadLab', () => {
  const ok = () => Promise.resolve(new Response(JSON.stringify(LAB), { status: 200 }));

  it('fetches /api/lab from the origin with a 60 s revalidate and no cookie', async () => {
    const get = vi.fn(ok);
    expect(await loadLab('https://api.example', get as typeof fetch)).toEqual(LAB);
    const [url, init] = get.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example/api/lab');
    expect(init).toMatchObject({ next: { revalidate: 60 } });
    expect(init.headers).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('falls back on a rejected fetch or a non-200 answer', async () => {
    const refused = () => Promise.reject(new TypeError('fetch failed'));
    expect(await loadLab('http://x', refused as typeof fetch)).toBeNull();
    const down = () => Promise.resolve(new Response('no', { status: 503 }));
    expect(await loadLab('http://x', down as typeof fetch)).toBeNull();
    const throws = () => {
      throw new TypeError('Invalid URL');
    };
    expect(await loadLab('', throws as typeof fetch)).toBeNull();
  });

  it('gives up after the timeout and aborts the request', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hangs = (_: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    };
    const result = loadLab('http://x', hangs as typeof fetch);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBeNull();
    expect(signal?.aborted).toBe(true);
    vi.useRealTimers();
  });
});

describe('offlineCaps', () => {
  it('lists every cap from CAPS', () => {
    expect(offlineCaps()).toEqual([
      { category: 'demo', text: '$0.30 / session · $1.50 / day · $7.50 / month · $45 lifetime' },
      { category: 'family', text: '$25 lifetime' },
      { category: 'testing', text: '$19 lifetime' },
      { category: 'reserve', text: '$3 lifetime' },
    ]);
  });
});
