import { projectGame, type Campaign, type ProjectableState } from '@questpal/shared';
import dragonfall from '@questpal/shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChapterMap } from '../components/chapter-map';
import { chapterMap } from './map';

const campaign = dragonfall as unknown as Campaign;

/** Dragonfall Keep with only `found` discovered, the party at `here` in chapter `chapterId`. */
function game(chapterId: string, here: string, found: string[]) {
  const state: ProjectableState = {
    campaign,
    chapterId,
    locationId: here,
    round: 1,
    finished: false,
    heroes: [],
    pendingChecks: {},
    lastFailed: {},
    combat: null,
    discovered: { location: found, clue: [], npc: [], item: [] },
  };
  return projectGame(state);
}
const svg = (g: ReturnType<typeof game>, width?: number) =>
  renderToStaticMarkup(createElement(ChapterMap, { game: g, width }));

describe('chapter map', () => {
  it('undiscovered location names never appear in the SVG', () => {
    const html = svg(game('ch1', 'oakhollow', ['oakhollow']));
    expect(html).toContain('Oakhollow');
    for (const l of campaign.locations.filter((l) => l.id !== 'oakhollow')) {
      expect(html).not.toContain(l.name);
      expect(html).not.toContain(l.id);
    }
    // No DM notes either, for any place.
    for (const l of campaign.locations) expect(html).not.toContain(l.dmOnly.notes);
    expect(svg(game('ch1', 'oakhollow', ['oakhollow']), 360)).not.toContain('Castle Brightvale');
  });

  it('a discovered place gets its name and a path to where the party is', () => {
    const m = chapterMap(game('ch1', 'oakhollow', ['oakhollow', 'castle-brightvale']));
    expect(m.places.map((p) => [p.name, p.here])).toEqual([
      ['Oakhollow', true],
      ['Castle Brightvale', false],
    ]);
    expect(m.paths).toHaveLength(1);
    expect(svg(game('ch1', 'oakhollow', ['oakhollow', 'castle-brightvale']))).toContain('Castle Brightvale'); // prettier-ignore
  });

  it("shows only the current chapter's places, plus wherever the party stands", () => {
    const found = ['oakhollow', 'castle-brightvale', 'whisperwood'];
    expect(chapterMap(game('ch2', 'whisperwood', found)).places.map((p) => p.name)).toEqual(['Whisperwood']); // prettier-ignore
    // The party walked ahead into chapter 2's place before chapter 1 ended: it is still on the map.
    expect(chapterMap(game('ch1', 'whisperwood', found)).places.map((p) => p.name)).toEqual(['Oakhollow', 'Castle Brightvale', 'Whisperwood']); // prettier-ignore
  });

  it('keeps places in discovery order, so a new find never moves the old ones', () => {
    const one = chapterMap(game('ch1', 'oakhollow', ['oakhollow']));
    const two = chapterMap(game('ch1', 'oakhollow', ['oakhollow', 'castle-brightvale']));
    expect(two.places[0]).toEqual(one.places[0]);
  });

  it('fits many places inside the known side, left of the fog', () => {
    const many = game('ch1', 'oakhollow', ['oakhollow']);
    many.campaign.locations = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      name: `Place ${i}`,
      chapterId: 'ch1',
      connections: i ? [`p${i - 1}`] : [],
      description: '',
    }));
    many.discovered.location = many.campaign.locations.map((l) => l.id);
    for (const width of [560, 360]) {
      const m = chapterMap(many, width);
      expect(m.places).toHaveLength(8);
      expect(m.paths).toHaveLength(7);
      for (const p of m.places) {
        expect(p.x).toBeGreaterThan(0);
        expect(p.x).toBeLessThan(m.fogX);
      }
    }
  });

  it('names where the party is for screen readers', () => {
    expect(svg(game('ch1', 'castle-brightvale', ['oakhollow', 'castle-brightvale']))).toContain(
      'aria-label="Chapter map. You are at Castle Brightvale. Places found: Oakhollow, Castle Brightvale."',
    );
  });
});
