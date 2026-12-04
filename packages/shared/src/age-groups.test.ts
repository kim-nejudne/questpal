import { describe, expect, it } from 'vitest';
import { AGE_GROUPS } from './age-groups.js';

describe('AGE_GROUPS', () => {
  it.each([
    ['6-8', [2, 4], 60, 2.5, 10, 1, 8, 12, [2, 3]],
    ['9-10', [3, 5], 90, 4.5, null, 2, 10, 15, [3, 5]],
    ['11-12', [4, 6], 120, 6.5, null, 3, 10, 15, [3, 5]],
  ] as const)(
    'holds the spec §2.2 targets for ages %s',
    (id, sentences, words, fk, sentenceCap, scary, normal, hard, rounds) => {
      const g = AGE_GROUPS[id];
      expect(g.replySentences).toEqual({ min: sentences[0], max: sentences[1] });
      expect(g.replyWordCap).toBe(words);
      expect(g.fkGradeMax).toBe(fk);
      expect(g.sentenceWordCap).toBe(sentenceCap);
      expect(g.scariness.level).toBe(scary);
      expect(g.difficulty).toEqual({ normal, hard });
      expect(g.fightRounds).toEqual({ min: rounds[0], max: rounds[1] });
    },
  );

  it('covers ages 6 to 12 with no gap or overlap', () => {
    const ages = Object.values(AGE_GROUPS).flatMap((g) =>
      Array.from({ length: g.maxAge - g.minAge + 1 }, (_, i) => g.minAge + i),
    );
    expect(ages).toEqual([6, 7, 8, 9, 10, 11, 12]);
  });
});
