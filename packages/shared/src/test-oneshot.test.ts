// The scripted test one-shot (F18): seeded as a library campaign in dev and tests, never for visitors.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Campaign } from './campaign.js';
import { validateCampaign } from './validate-campaign.js';

const json = JSON.parse(
  readFileSync(new URL('../fixtures/test-oneshot.json', import.meta.url), 'utf8'),
) as unknown;

describe('test one-shot fixture', () => {
  it('parses and passes validate-campaign with zero issues', () => {
    expect(validateCampaign(Campaign.parse(json))).toEqual([]);
  });

  it('is a one-shot with two connected places and one fight', () => {
    const c = Campaign.parse(json);
    expect(c.meta).toMatchObject({ id: 'test-oneshot', length: 'one-shot', source: 'library' });
    expect(c.locations.map((l) => [l.id, l.connections])).toEqual([
      ['village', ['cave']],
      ['cave', ['village']],
    ]);
    expect(c.encounters.map((e) => e.id)).toEqual(['e1']);
  });
});
