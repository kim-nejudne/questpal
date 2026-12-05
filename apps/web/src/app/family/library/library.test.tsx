import type { LibraryCard } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CampaignCard } from './library-panel';

const card: LibraryCard = {
  id: 'c1',
  title: 'Test Trail',
  themeId: 'pirates',
  length: 'one-shot',
  ageRange: { min: 6, max: 10 },
  hook: 'Find the lost cheese.',
  source: 'library',
  status: 'approved',
  playthroughs: [],
};
const html = (c: Partial<LibraryCard>) =>
  renderToStaticMarkup(<CampaignCard card={{ ...card, ...c }} onStarted={async () => {}} />);

describe('/family/library cards', () => {
  it('an approved card shows its badge, meta and Start new playthrough', () => {
    const h = html({});
    expect(h).toContain('Approved');
    expect(h).toContain('Pirates');
    expect(h).toContain('Ages 6–10');
    expect(h).toContain('Start new playthrough');
    expect(h).not.toContain('Continue');
  });

  it('a draft can’t start', () => {
    const h = html({ status: 'draft', source: 'family' });
    expect(h).toContain('Draft');
    expect(h).toContain('Made by your family');
    expect(h).not.toContain('Start new playthrough');
  });

  it('a playthrough in progress gets a Continue to its table', () => {
    const h = html({
      status: 'in-progress',
      playthroughs: [{ id: 'p1', startedAt: '2026-12-05T10:00:00.000Z' }],
    });
    expect(h).toContain('In progress');
    expect(h).toContain('href="/table/p1"');
    expect(h).toContain('Start new playthrough');
  });
  it('only the family’s own campaigns can be deleted', () => {
    expect(html({ source: 'family' })).toContain('Delete campaign');
    expect(html({ source: 'library' })).not.toContain('Delete campaign');
  });
});
