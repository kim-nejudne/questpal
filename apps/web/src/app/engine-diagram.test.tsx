// F84: the under-the-hood diagram prints the caps the API enforces and reads as an ordered list.
import { CAPS } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { capsLine, EngineDiagram, NODES } from './engine-diagram';

const html = renderToStaticMarkup(<EngineDiagram />);

describe('EngineDiagram', () => {
  it('prints the demo caps from CAPS', () => {
    const { perSession, daily, lifetime } = CAPS.demo;
    expect(capsLine()).toBe(
      `demo: $${perSession!.toFixed(2)}/session · $${daily!.toFixed(2)}/day · $${lifetime} lifetime`,
    );
    expect(capsLine()).toBe('demo: $0.30/session · $1.50/day · $45 lifetime');
    expect(html).toContain(capsLine());
    expect(capsLine({ lifetime: 2.5 })).toBe('demo: $2.50 lifetime');
  });

  it('reads the six steps in order as a list, arrows hidden', () => {
    const steps = [...html.matchAll(/<strong class="flow-title">([^<]+)<\/strong>/g)].map(
      (m) => m[1],
    );
    expect(steps).toEqual([
      'Player action',
      'Claude (LLM)',
      'Typed DM tools',
      'Rules engine',
      'Player projection',
      'TV + phones',
    ]);
    expect(html).toContain('id="under-the-hood"');
    expect(html.match(/<ol class="flow-nodes" role="list">/g)).toHaveLength(1);
    for (const svg of html.match(/<svg class="arrow[^>]*>/g)!)
      expect(svg).toContain('aria-hidden="true"');
  });

  it('keeps every node line to 14 characters, so no token wraps at 1024 px', () => {
    for (const n of NODES) for (const line of n.lines) expect(line.length).toBeLessThanOrEqual(14);
  });

  it('has the three callouts with their links, and the narration and bounce notes for small screens', () => {
    for (const title of [
      'Hard cost caps',
      'Rules in code, not in the prompt',
      'Evals on every prompt change',
    ])
      expect(html.split(`<h3>${title}</h3>`).length - 1).toBe(2);
    expect(html).toContain('Narration takes the other lane');
    expect(html).toContain(
      'href="https://github.com/kim-nejudne/questpal/tree/main/apps/api/src/spend"',
    );
    expect(html).toContain('href="/lab"');
    expect(html).toContain('href="/demo"');
    expect(html).not.toMatch(/How it’s built|money-wings|abacus/);
  });
});
