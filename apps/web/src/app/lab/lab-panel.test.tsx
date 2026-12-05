import { MODELS, type LabData } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LabBody, score, threshold } from './lab-panel';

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

  it('with nothing yet: says so', () => {
    const html = renderToStaticMarkup(
      <LabBody data={{ suites: [], spend: [], cache: { days: 7, calls: 0, hitRate: null } }} />,
    );
    expect(html).toContain('No eval runs yet.');
    expect(html).toContain('No DM calls yet');
    expect(html).not.toContain('History by prompt version');
  });
});
