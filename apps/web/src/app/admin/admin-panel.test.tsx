import type { AdminOverview } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdminBody } from './admin-panel';

const overview: AdminOverview = {
  spend: [
    {
      category: 'demo',
      caps: [
        { period: 'lifetime', spentUsd: 3.75, capUsd: 45 },
        { period: 'monthly', spentUsd: 1.75, capUsd: 7.5 },
        { period: 'daily', spentUsd: 1.35, capUsd: 1.5 },
      ],
    },
    { category: 'family', caps: [{ period: 'lifetime', spentUsd: 0, capUsd: 25 }] },
  ],
  demoToday: { sessions: 7, completions: 4, flags: 2 },
  flags: { demo_enabled: true, family_enabled: false, generation_enabled: false },
  cache: [
    { window: '1h', calls: 3, rate: 700 / 1500 },
    { window: '24h', calls: 0, rate: null },
  ],
};

describe('/admin', () => {
  it('each kill switch is a toggle with its state in words', () => {
    const html = renderToStaticMarkup(<AdminBody overview={overview} db />);
    expect(html).toMatch(
      /aria-pressed="true"[^>]*>.*?Demo<\/span>.*?\/icons\/check\.svg.*?ON<\/span>/,
    );
    expect(html).toMatch(
      /aria-pressed="false"[^>]*>.*?Family play<\/span>.*?\/icons\/zzz\.svg.*?OFF<\/span>/,
    );
    expect(html).toMatch(
      /aria-pressed="false"[^>]*>.*?Generation<\/span>.*?\/icons\/zzz\.svg.*?OFF<\/span>/,
    );
  });

  it('spend against every cap in numbers, with the bar marked from 80%', () => {
    const html = renderToStaticMarkup(<AdminBody overview={overview} db />);
    expect(html).toContain('$3.750 / $45.000 · 8%');
    expect(html).toContain('$1.750 / $7.500 · 23%');
    expect(html).toContain('$1.350 / $1.500 · 90%');
    expect(html.match(/data-high/g)).toHaveLength(1);
    expect(html).toContain('$0.000 / $25.000 · 0%');
  });

  it("today's demo numbers and the database's health", () => {
    const up = renderToStaticMarkup(<AdminBody overview={overview} db />);
    for (const [label, n] of [
      ['Sessions', 7],
      ['Completions', 4],
      ['Flags', 2],
    ] as const)
      expect(up).toContain(`>${label}</dt><dd>${n}</dd>`);
    expect(up).toMatch(/OK<\/span>/);
    expect(renderToStaticMarkup(<AdminBody overview={overview} db={false} />)).toContain(
      'Not reachable',
    );
  });

  it('the live cache hit rate over the last hour and day, saying so when there were no calls', () => {
    const html = renderToStaticMarkup(<AdminBody overview={overview} db />);
    expect(html).toContain('>Last hour</dt><dd>47%</dd><dd>3 calls</dd>');
    expect(html).toContain('>Last 24 hours</dt><dd>No calls yet</dd><dd>0 calls</dd>');
  });
});
