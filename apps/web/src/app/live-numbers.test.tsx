// F85: ⑤ renders the tiles from `GET /api/lab`, or the offline panel from CAPS when it didn't answer.
import type { LabData } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LiveNumbersView } from './live-numbers';

const NOW = new Date('2026-12-07T06:12:45Z');
const LAB: LabData = {
  suites: [
    {
      suite: 'dm-smoke',
      model: 'claude-sonnet-5-5',
      versions: [
        {
          promptHash: 'a'.repeat(64),
          runs: 1,
          lastRunAt: '2026-12-06T06:00:00Z',
          costUsd: 0.1,
          gitSha: '79a72fa0',
          scores: {
            'reading-grade': { value: 0.5, n: 4, ok: false },
            injection: { value: 1, n: 3, ok: true },
          },
        },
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
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('LiveNumbersView', () => {
  it('renders the eval rows, the caps, the testing budget and the render time', () => {
    const html = renderToStaticMarkup(<LiveNumbersView data={LAB} now={NOW} />);
    const t = text(html);
    expect(t).toContain('Numbers, not adjectives.');
    expect(t).toContain('updated 06:12 UTC · cached 60 s');
    expect(t).toContain('dm-smoke · sonnet-5.5 · 79a72fa · Dec 6');
    expect(t.indexOf('Injection → unauthorized state change')).toBeLessThan(
      t.indexOf('Reading grade within age target'),
    );
    expect(t).toContain('✓ pass');
    expect(t).toContain('✗ miss');
    expect(t).toContain('3/3');
    expect(t).toContain('2/4');
    expect(t).toContain('$0.30 / session · $1.50 / day · $45 lifetime');
    expect(t).toContain('spent $0.37');
    expect(t).toContain('of $19 lifetime, every eval run so far');
    expect(t).toContain('Not measured yet');
    expect(html).toContain('style="width:1.947');
    expect(t).not.toContain('offline');
  });

  it('renders the offline panel from CAPS when the fetch failed', () => {
    const t = text(renderToStaticMarkup(<LiveNumbersView data={null} now={NOW} />));
    expect(t).toContain('Live numbers are offline');
    expect(t).toContain('The numbers service didn’t answer, so here is what doesn’t need it.');
    expect(t).toContain('$0.30 / session · $1.50 / day · $7.50 / month · $45 lifetime');
    expect(t).toContain('Try /lab →');
    expect(t).toContain('Eval suites on GitHub →');
    expect(t).not.toContain('updated');
  });

  it('falls back on a malformed answer instead of failing the page', () => {
    const broken = { suites: null } as unknown as LabData;
    const t = text(renderToStaticMarkup(<LiveNumbersView data={broken} now={NOW} />));
    expect(t).toContain('Live numbers are offline');
    // A 200 whose numbers drifted (a half-deployed API): still the offline panel, never a throw.
    const drifted = structuredClone(LAB);
    (drifted.spend[0] as { spentUsd: unknown }).spentUsd = '0.00';
    const d = text(renderToStaticMarkup(<LiveNumbersView data={drifted} now={NOW} />));
    expect(d).toContain('Live numbers are offline');
  });
});
