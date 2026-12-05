import type { DemoEndView } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EndBody, usd } from './end-card';

const end: DemoEndView = {
  title: 'Test Trail',
  themeId: 'fantasy',
  recap: 'Wren and Wizard finished Test Trail! <b>x</b>',
  stats: { turns: 12, toolCalls: 31, rejections: 2, costUsd: 0.1416 },
  playsLeft: 1,
};

describe('end card', () => {
  it('shows the recap as text and the four numbers, the cost as the 🔧 panel does', () => {
    const html = renderToStaticMarkup(<EndBody end={end} />);
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;'); // a text node, never markup
    for (const [label, value] of [
      ['Turns', '12'],
      ['Tool calls', '31'],
      ['Rejections', '2'],
      ['Cost', '\\$0\\.142'], // a RegExp
    ] as const)
      expect(html).toMatch(new RegExp(`>${label}</dt><dd[^>]*>${value}</dd>`));
    expect(html).toContain('Play another');
    expect(html).not.toContain('Come back tomorrow');
  });

  it('with no sessions left today, Play another becomes the limit message', () => {
    const html = renderToStaticMarkup(<EndBody end={{ ...end, playsLeft: 0 }} />);
    expect(html).toContain('played 3 adventures today. Come back tomorrow!');
    expect(html).not.toContain('Play another');
    // The page's own link row already has /lab and the Workshop.
    expect(html).not.toContain('href="/lab"');
  });

  it('formats dollars to a tenth of a cent', () => {
    expect([usd(0), usd(0.0049), usd(0.3)]).toEqual(['$0.000', '$0.005', '$0.300']);
  });
});
