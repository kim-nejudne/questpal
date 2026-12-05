import { describe, expect, it } from 'vitest';
import { filterLibrary, fitsAgeGroup, type LibraryCard } from './library.js';

const card = (over: Partial<LibraryCard>): LibraryCard => ({
  id: 'c',
  title: 'T',
  themeId: 'fantasy',
  length: 'one-shot',
  ageRange: { min: 6, max: 12 },
  hook: 'h',
  source: 'library',
  status: 'approved',
  playthroughs: [],
  ...over,
});

describe('library filters', () => {
  it('an age group fits when the ranges overlap', () => {
    expect(fitsAgeGroup({ min: 8, max: 10 }, '6-8')).toBe(true);
    expect(fitsAgeGroup({ min: 8, max: 10 }, '11-12')).toBe(false);
    expect(fitsAgeGroup({ min: 11, max: 12 }, '9-10')).toBe(false);
  });

  it('filters by theme, length and age together; no filter keeps all', () => {
    const cards = [
      card({ id: 'a' }),
      card({ id: 'b', themeId: 'pirates', length: 'full' }),
      card({ id: 'c', ageRange: { min: 11, max: 12 } }),
    ];
    expect(filterLibrary(cards, {}).map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(filterLibrary(cards, { themeId: 'pirates' }).map((c) => c.id)).toEqual(['b']);
    expect(filterLibrary(cards, { length: 'one-shot', ageGroup: '6-8' }).map((c) => c.id)).toEqual(['a']); // prettier-ignore
  });
});
