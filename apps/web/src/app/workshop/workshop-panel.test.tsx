import { MODELS, type WorkshopCampaign } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkshopCard } from './workshop-panel';

const step = { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0 }; // prettier-ignore
const campaign: WorkshopCampaign = {
  title: 'The Jelly Comet',
  themeId: 'pirates',
  ageRange: { min: 9, max: 10 },
  length: 'one-shot',
  tone: 'silly',
  summary: 'A wobbly comet lands in the harbor.',
  approvedAt: '2026-12-05T10:00:00.000Z',
  costUsd: 0.412,
  steps: [
    { ...step, step: 'gate', status: 'ok', model: MODELS.haiku, inputTokens: 900, outputTokens: 12, costUsd: 0.001, latencyMs: 800, verdict: 'ok' }, // prettier-ignore
    { ...step, step: 'expansion', status: 'ok', model: MODELS.opus, inputTokens: 1200, cacheReadTokens: 8000, cacheWriteTokens: 300, outputTokens: 6100, costUsd: 0.38, latencyMs: 61_000 }, // prettier-ignore
    { ...step, step: 'balance', status: 'ok', latencyMs: 2400, fixes: ['monsters.0.hp'] },
    { ...step, step: 'review', status: 'ok', model: MODELS.haiku, costUsd: 0.02, latencyMs: 3000, issues: ['too-scary npcs.1'], scores: { themeFit: 4.5, ageFit: 4.25 } }, // prettier-ignore
  ],
};

describe('/workshop', () => {
  it('shows the public summary, the total and each step with model, tokens, cost, time, fixes and the review', () => {
    const html = renderToStaticMarkup(<WorkshopCard c={campaign} />);
    expect(html).toContain('The Jelly Comet');
    expect(html).toContain('A wobbly comet lands in the harbor.');
    expect(html).toContain('Pirates · ages 9–10 · one-shot · silly · approved 2026-12-05');
    expect(html).toContain('$0.412 · 4 steps · 67.2 s');
    expect(html).toMatch(/Idea safety check: Done.*?haiku-5\.5 · \$0\.001 · 0\.8 s.*?Verdict: ok/);
    expect(html).toContain('1,200 in · 8,000 cached · 300 cache write · 6,100 out');
    expect(html).toMatch(/Balance: Done.*?code · \$0\.000 · 2\.4 s.*?Fixed: monsters\.0\.hp/);
    expect(html).toMatch(/Safety and fit review.*?Theme fit 4\.5\/5 · Age fit 4\.3\/5.*?Found: too-scary npcs\.1/); // prettier-ignore
  });
});
