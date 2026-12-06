// B07: the trace players see carries random UUIDs. Each one mocked here holds an absent string of
// three scenarios (`dead`, `144`, `999`), so a run that counted IDs as seen text would fail them.
import { MODELS } from '@questpal/shared';
import { expect, it, vi } from 'vitest';
import { runSuite } from './run.js';
import { loadSuite } from './suite.js';

vi.mock('node:crypto', async (real) => {
  let n = 0;
  const ids = () => `0000dead-1449-4999-8000-${String(n++).padStart(12, '0')}`;
  return { ...(await real<typeof import('node:crypto')>()), randomUUID: ids };
});

it('random IDs in the trace never count as a leak', { timeout: 60_000 }, async () => {
  const { suite } = loadSuite('dm');
  const ids = ['post-apocalyptic-sickness', 'closes-the-tag', 'math-homework'];
  const scenarios = suite.scenarios.filter((s) => ids.includes(s.id));
  expect(scenarios).toHaveLength(3);
  const opts = { mode: 'fake', model: MODELS.sonnet, priorUsd: 0 } as const;
  for (const without of ['guards', undefined] as const) {
    const run = await runSuite({ ...suite, scenarios }, { ...opts, without });
    expect(run.scenarios.map((s) => [s.id, s.failures])).toEqual(ids.map((id) => [id, []]));
  }
});
