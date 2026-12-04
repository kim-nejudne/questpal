// Flesch-Kincaid grade and word counts for player-facing text and DM replies (spec §2.2, §11).
// Pure string maths, so the web app, the API and the evals all score text the same way.

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

export function words(text: string): string[] {
  return text.match(WORD) ?? [];
}

export function wordCount(text: string): number {
  return words(text).length;
}

// shortcut: English vowel-group heuristic, off by one on some words (e.g. "everything" → 4);
// swap in a pronunciation dictionary if reading-level evals disagree with Kim's labels.
export function syllables(word: string): number {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length <= 3) return 1; // also numbers and non-Latin words
  if (/[^aeiouy]les$/.test(w))
    w = w.slice(0, -1); // castles → castle
  else if (/ies$/.test(w))
    w = w.slice(0, -2); // berries → berri
  else if (/es$/.test(w) && !/(?:[sxz]|ch|sh|ge|ce)es$/.test(w))
    w = w.slice(0, -2); // makes; horses keeps it
  else if (/ed$/.test(w) && !/[td]ed$/.test(w)) w = w.slice(0, -2); // jumped; wanted keeps it
  if (/e$/.test(w) && !/(?:[^aeiouy]le|ee)$/.test(w)) w = w.slice(0, -1); // make; table and free keep it
  w = w.replace(/^y/, '');
  return Math.max(1, w.match(/[aeiouy]+/g)?.length ?? 0);
}

export type Readability = { words: number; sentences: number; syllables: number; grade: number };

export function readability(text: string): Readability {
  const list = words(text);
  if (list.length === 0) return { words: 0, sentences: 0, syllables: 0, grade: 0 };
  const sentences = Math.max(1, text.split(/[.!?]+/).filter((s) => wordCount(s) > 0).length);
  const syl = list.reduce((sum, w) => sum + syllables(w), 0);
  const grade = 0.39 * (list.length / sentences) + 11.8 * (syl / list.length) - 15.59;
  return { words: list.length, sentences, syllables: syl, grade };
}
