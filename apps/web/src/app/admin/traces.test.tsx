import type { AdminRunRow, AdminTrace } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunsBody } from './runs';
import { TracesBody } from './traces';

const trace: AdminTrace = {
  id: 'call-1',
  createdAt: '2026-12-06T12:00:00.000Z',
  category: 'demo',
  purpose: 'dm',
  model: 'claude-sonnet-5-5',
  turnId: 'turn-1',
  generationRunId: null,
  evalRunId: null,
  inputTokens: 600,
  cacheWriteTokens: 100,
  cacheReadTokens: 300,
  outputTokens: 80,
  costUsd: 0.0042,
  ttftMs: 900,
  totalMs: 2100,
  stopReason: 'tool_use',
  error: null,
  tools: ['roll_check', 'end_turn'],
  rejections: [{ tool: 'give_item', code: 'unknown_item' }],
  verdicts: [{ stage: 'output', verdict: 'pass' }],
  retrievedFacts: 2,
};

describe('/admin trace search', () => {
  it('a labelled field for each filter: turn, session, category and error', () => {
    const html = renderToStaticMarkup(<TracesBody traces={null} />);
    for (const [id, name] of [['trace-turn', 'turn'], ['trace-session', 'session'], ['trace-category', 'category'], ['trace-error', 'error']]) // prettier-ignore
      expect(html).toMatch(new RegExp(`<label for="${id}">[^<]+</label><(input|select) id="${id}"[^>]*name="${name}"`)); // prettier-ignore
    expect(html).toContain('<option value="family">family</option>');
    expect(html).toContain('>Search<');
  });

  it('each trace shows its numbers, codes, tools and ids; a failed one is marked', () => {
    const html = renderToStaticMarkup(
      <TracesBody traces={[trace, { ...trace, id: 'call-2', error: 'api_529', tools: [] }]} />,
    );
    expect(html).toMatch(/check\.svg[^>]*> OK · demo · dm · claude-sonnet-5-5/);
    expect(html).toContain('Failed · demo · dm');
    expect(html).toContain('in 600 · cache write 100 · cache read 300 · out 80');
    expect(html).toContain('first token 900 ms · total 2100 ms');
    expect(html).toContain('tools roll_check, end_turn');
    expect(html).toContain('rejected give_item unknown_item');
    expect(html).toContain('verdicts output pass');
    expect(html).toContain('facts retrieved 2');
    expect(html).toContain('call call-1 · turn turn-1');
    expect(html).toContain('error api_529');
    expect(html.match(/data-status="failed"/g)).toHaveLength(1);
  });
});

describe('/admin generation runs', () => {
  const run: AdminRunRow = {
    id: 'run-1',
    category: 'reserve',
    status: 'stored',
    costUsd: 0.5,
    createdAt: '2026-12-06T12:00:00.000Z',
    finishedAt: '2026-12-06T12:05:00.000Z',
    steps: 8,
    error: null,
  };

  it('each run: library or family, status, cost, steps and its last error', () => {
    const html = renderToStaticMarkup(
      <RunsBody runs={[run, { ...run, id: 'run-2', category: 'family', status: 'failed', steps: 1, error: 'api_529', finishedAt: null }]} />, // prettier-ignore
    );
    expect(html).toMatch(/Library · <img[^>]*check\.svg[^>]*> stored · \$0\.500/);
    expect(html).toContain('8 steps · finished');
    expect(html).toContain('Family · failed');
    expect(html).toContain('1 step · error api_529 · not finished');
    expect(html.match(/data-status="failed"/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<RunsBody runs={[]} />)).toContain('No runs yet.');
    expect(renderToStaticMarkup(<RunsBody runs={null} />)).toContain('Loading…');
  });
});
