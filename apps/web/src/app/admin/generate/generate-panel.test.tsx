import { Campaign, type AdminCampaignView, type GenerationStep } from '@questpal/shared';
import oneShot from '@questpal/shared/fixtures/test-oneshot.json' with { type: 'json' };
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { inputsFrom } from '../../../components/generation-fields';
import { CampaignResult, OutcomeNote, StepList } from './generate-panel';

const campaign = Campaign.parse(oneShot);
const view = (over: Partial<AdminCampaignView> = {}): AdminCampaignView => ({
  campaignId: '00000000-0000-4000-8000-000000000001',
  versionId: '00000000-0000-4000-8000-000000000002',
  status: 'draft',
  slug: null,
  campaign: { ...campaign, meta: { ...campaign.meta, themeId: 'pirates' } },
  scores: { themeFit: 4.5, ageFit: 4.25 },
  costUsd: 1.234,
  ...over,
});
const step = (s: Partial<GenerationStep>): GenerationStep => ({
  step: 'outline',
  status: 'ok',
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
  ...s,
});

describe('/admin/generate', () => {
  it('builds the body from the form, with free text only when filled in', () => {
    const form = new FormData();
    for (const [k, v] of Object.entries({
      themeId: 'scifi',
      customTheme: 'ignored',
      length: 'one-shot',
      ageGroup: '9-10',
      tone: 'silly',
      partySize: '2',
      idea: '  ',
    }))
      form.set(k, v);
    expect(inputsFrom(form)).toEqual({
      themeId: 'scifi',
      length: 'one-shot',
      ageGroup: '9-10',
      tone: 'silly',
      partySize: 2,
    });
    form.set('themeId', 'other');
    form.set('idea', ' Robots ');
    expect(inputsFrom(form)).toMatchObject({ customTheme: 'ignored', idea: 'Robots' });
  });

  it('each step in words with its cost, time, scores and codes', () => {
    const html = renderToStaticMarkup(
      <StepList
        running
        steps={[
          step({ step: 'gate', status: 'skipped' }),
          step({ step: 'expansion', costUsd: 0.5, latencyMs: 41_200 }),
          step({ step: 'validate', status: 'failed', issues: ['dangling-id encounters.0'] }),
          step({ step: 'review', costUsd: 0.01, scores: { themeFit: 4, ageFit: 3.5 } }),
        ]}
      />,
    );
    expect(html).toContain('Idea safety check: Skipped');
    expect(html).toContain('Full campaign: Done');
    expect(html).toContain('$0.500 · 41.2 s');
    expect(html).toContain('Code checks: Failed');
    expect(html).toContain('Found: dangling-id encounters.0');
    expect(html).toContain('Theme fit 4.0 / 5 · Age fit 3.5 / 5');
    expect(html).toContain('Total $0.510');
    expect(html).toContain('Working on the next step');
  });

  it('a failed run names its step, error and reasons', () => {
    const html = renderToStaticMarkup(
      <OutcomeNote
        outcome={{
          status: 'failed',
          runId: 'r',
          step: 'review',
          error: 'unsafe',
          reasons: ['hard-rule npcs.0'],
        }}
      />,
    );
    expect(html).toContain('failed at “Safety and fit review” (unsafe)');
    expect(html).toContain('Still wrong: hard-rule npcs.0');
  });

  it('shows the result with full spoilers, scores, cost, Approve and Export', () => {
    const html = renderToStaticMarkup(<CampaignResult view={view()} />);
    expect(html).toContain(campaign.meta.title);
    expect(html).toContain('Draft, waiting for approval');
    expect(html).toContain('Theme fit 4.5 / 5 · Age fit 4.3 / 5 · Cost $1.234');
    expect(html).toContain('Approve</');
    expect(html).toContain('Export JSON');
    // dmOnly content is all there, as text.
    expect(html).toContain(campaign.world.dmOnly.bigSecret.replaceAll("'", '&#x27;'));
    expect(html).toContain(`Monsters (${campaign.monsters.length})`);
    expect(html).toContain('&quot;dmOnly&quot;');
  });

  it('an approved demo campaign says where it is offered and has no Approve', () => {
    const html = renderToStaticMarkup(
      <CampaignResult view={view({ status: 'approved', slug: 'pirates-oneshot' })} duplicate />,
    );
    expect(html).toContain('Approved · on /demo as pirates-oneshot');
    expect(html).toContain('already made this campaign');
    expect(html).not.toContain('Approve</');
  });
});
