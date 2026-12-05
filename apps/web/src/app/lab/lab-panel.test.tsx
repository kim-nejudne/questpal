import { MODELS, type LabData } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LabBody, measure, score, threshold } from './lab-panel';

const data: LabData = {
  suites: [
    {
      suite: 'dm',
      model: MODELS.sonnet,
      versions: [
        { promptHash: 'b'.repeat(64), runs: 1, lastRunAt: '2026-12-04T10:00:00.000Z', costUsd: 1.3, gitSha: '3333333abc', scores: { 'tool-accuracy': { value: 0.95, n: 12, ok: true }, 'kid-safety': { value: 0.875, n: 8, ok: false } } }, // prettier-ignore
        { promptHash: 'a'.repeat(64), runs: 2, lastRunAt: '2026-12-01T10:00:00.000Z', costUsd: 1.2, gitSha: '2222222', scores: { 'tool-accuracy': { value: 0.85, n: 12, ok: false } } }, // prettier-ignore
      ],
    },
  ],
  spend: [
    { category: 'demo', spentUsd: 4.5, capUsd: 45 },
    { category: 'testing', spentUsd: 2.5, capUsd: 19 },
  ],
  measurements: [
    { id: 'streaming', model: MODELS.sonnet, promptHash: 'c'.repeat(64), ranAt: '2026-12-05T10:00:00.000Z', costUsd: 0, gitSha: '4444444', measures: { wait: { before: 4200, after: 850, n: 300 } } }, // prettier-ignore
    { id: 'rag', model: MODELS.haiku, promptHash: 'd'.repeat(64), ranAt: '2026-12-03T10:00:00.000Z', costUsd: 0, gitSha: '5555555', measures: { 'tokens-100': { before: 32560, after: 1337, n: 20 }, crossover: { before: null, after: 18, n: 100 }, retired: { before: 1, after: 2, n: 1 } } }, // prettier-ignore
  ],
  cache: { days: 7, calls: 40, hitRate: 0.8123 },
};

describe('/lab', () => {
  it('formats rates as percentages and fit out of 5, with the §11.2 threshold', () => {
    expect(score('tool-accuracy', 0.95)).toBe('95%');
    expect(threshold('tool-accuracy')).toBe('≥ 90%');
    expect(threshold('classifier-false-positives')).toBe('≤ 5%');
    expect(threshold('theme-age-fit')).toBe('≥ 4.0/5');
    expect(threshold('spotlight')).toBe('shown only');
  });

  it('the latest score per suite and model against its threshold, with the previous version', () => {
    const html = renderToStaticMarkup(<LabBody data={data} />);
    expect(html).toContain('dm · sonnet-5.5');
    expect(html).toContain('2026-12-04 · prompt bbbbbbbb · run cost $1.300 · commit 3333333');
    expect(html).toMatch(/Tool-call accuracy.*?check\.svg.*?pass.*?95%.*?≥ 90% · n=12 · was 85%/);
    expect(html).toMatch(/Kid safety scenarios.*?raised-hand\.svg.*?fail.*?87\.5%.*?≥ 100%/);
  });

  it('history per prompt version, newest first', () => {
    const html = renderToStaticMarkup(<LabBody data={data} />);
    expect(html).toMatch(
      /prompt bbbbbbbb.*?2026-12-04 · 1 run · 1\/2 pass · \$1\.300.*?prompt aaaaaaaa.*?2026-12-01 · 2 runs · 0\/1 pass/,
    );
  });

  it('spend totals against caps and the cache hit rate', () => {
    const html = renderToStaticMarkup(<LabBody data={data} />);
    expect(html).toContain('Testing (evals)');
    expect(html).toContain('$2.500 of $19.000');
    expect(html).toContain('81% cache hit rate');
    expect(html).toContain('last 7 days (40 calls)');
  });

  it('§8 before/after: each row with its date, model, prompt hash and cost, values in their units', () => {
    expect(measure('rate', 0.9524)).toBe('95.2%');
    expect(measure('usd', 0.45)).toBe('$0.450');
    expect(measure('ms', 850)).toBe('850 ms');
    expect(measure('ms', 4250)).toBe('4.3 s');
    expect(measure('tokens', 32560)).toBe('32,560 tokens');
    expect(measure('count', 3.12)).toBe('3.1');
    expect(measure('sessions', 18)).toBe('18 sessions');
    expect(measure('rate', null)).toBe('—');
    const html = renderToStaticMarkup(<LabBody data={data} />);
    expect(html).toContain('<h3>Streaming</h3>');
    expect(html).toContain(
      '2026-12-05 · sonnet-5.5 · prompt cccccccc · run cost $0.000 · from logs',
    );
    expect(html).toMatch(/Wait for the whole reply.*?Streamed/);
    expect(html).toMatch(/Time until the first words.*?Before.*?4\.2 s.*?After.*?850 ms · n=300/);
    expect(html).toMatch(/Memory tokens at 100 sessions.*?32,560 tokens.*?1,337 tokens/);
    expect(html).toMatch(/RAG takes over after.*?Before<\/span> — .*?18 sessions/);
    expect(html).not.toContain('retired'); // a metric the row no longer has
    // A row this build doesn't know (a newer API) is left out, not a crash.
    const newer = { ...data, measurements: [{ ...data.measurements[0]!, id: 'routing' as 'rag' }, ...data.measurements] }; // prettier-ignore
    expect(renderToStaticMarkup(<LabBody data={newer} />)).toContain('<h3>Streaming</h3>');
  });

  it('with nothing yet: says so', () => {
    const html = renderToStaticMarkup(
      <LabBody
        data={{
          suites: [],
          spend: [],
          measurements: [],
          cache: { days: 7, calls: 0, hitRate: null },
        }}
      />,
    );
    expect(html).toContain('No eval runs yet.');
    expect(html).toContain('No measurements yet.');
    expect(html).toContain('No DM calls yet');
    expect(html).not.toContain('History by prompt version');
  });
});
