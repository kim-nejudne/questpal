import { describe, expect, it } from 'vitest';
import { readability, syllables, wordCount } from './readability.js';

// Reference grades: 0.39 × words/sentence + 11.8 × syllables/word − 15.59, with syllables
// counted by hand from a dictionary.
const fk = (words: number, sentences: number, syl: number) =>
  0.39 * (words / sentences) + 11.8 * (syl / words) - 15.59;

describe('syllables', () => {
  it.each([
    ['cat', 1],
    ['the', 1],
    ['make', 1],
    ['makes', 1],
    ['jumped', 1],
    ['wanted', 2],
    ['horses', 2],
    ['table', 2],
    ['little', 2],
    ['dragon', 2],
    ['berries', 2],
    ['happy', 2],
    ['goblin', 2],
    ['adventure', 3],
    ['beautiful', 3],
    ['enchanted', 3],
    ['butterfly', 3],
    ['invisible', 4],
    ['education', 4],
  ])('%s has %i', (word, n) => {
    expect(syllables(word)).toBe(n);
  });
});

describe('wordCount', () => {
  it('counts words, numbers and contractions, not punctuation', () => {
    expect(wordCount("The goblin's 3 pies — gone!")).toBe(5);
    expect(wordCount('')).toBe(0);
    expect(wordCount('  ...  ')).toBe(0);
  });
});

describe('readability', () => {
  it.each([
    // the(1) cat(1) sat(1) on(1) the(1) mat(1)
    ['The cat sat on the mat.', fk(6, 1, 6)],
    // the(1) dragon(2) flew(1) over(2) the(1) little(2) village(2) / everyone(3) cheered(1) loudly(2)
    ['The dragon flew over the little village. Everyone cheered loudly!', fk(10, 2, 17)],
    // find(1) the(1) cheese(1) before(2) the(1) goblins(2) eat(1) it(1)
    ['Find the cheese before the goblins eat it.', fk(8, 1, 10)],
    // a(1) sneaky(2) wizard(2) named(1) malgrim(2) put(1) a(1) magic(2) collar(2) on(1) her(1) neck(1)
    // that(1) makes(1) her(1) angry(2) and(1) obey(2) him(1)
    [
      'A sneaky wizard named Malgrim put a magic collar on her neck that makes her angry and obey him.',
      fk(19, 1, 26),
    ],
    // the(1) enchanted(3) armor(2) is(1) empty(2) inside(2) / it(1) moves(1) slowly(2) through(1)
    // the(1) great(1) hall(1) / can(1) you(1) dodge(1) it(1)
    [
      'The enchanted armor is empty inside. It moves slowly through the great hall. Can you dodge it?',
      fk(17, 3, 23),
    ],
    // brightvale(2) is(1) a(1) sunny(2) kingdom(2) of(1) farms(1) forests(2) and(1) castles(2)
    // protected(3) for(1) hundreds(2) of(1) years(1) by(1) a(1) friendly(2) red(1) dragon(2) named(1) ember(2)
    [
      'Brightvale is a sunny kingdom of farms, forests and castles, protected for hundreds of years by a friendly red dragon named Ember.',
      fk(22, 1, 33),
    ],
  ])('%s scores within 0.3 of the reference grade', (text, grade) => {
    expect(Math.abs(readability(text).grade - grade)).toBeLessThanOrEqual(0.3);
  });

  it('reports words and sentences', () => {
    expect(readability('Run! The bats are coming. Hide')).toMatchObject({ words: 6, sentences: 3 });
  });

  it('gives grade 0 for text with no words', () => {
    expect(readability('').grade).toBe(0);
  });
});
