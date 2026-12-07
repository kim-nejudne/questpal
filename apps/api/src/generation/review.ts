// Generation L7 (spec §7.7, §10.1), the pure parts: the campaign split into sections, the Haiku
// review's message, and its reply read into problems and scores. DECISIONS 70.
import type { GenerationReview } from '@questpal/prompts';
import { AGE_GROUPS, THEMES, type Campaign, type GenerationInputs } from '@questpal/shared';
import { escapeTags } from '../dm/context.js';
import type { Problem } from './repair.js';
import { gateText } from './request.js';

// SPEC-QUESTION: §7.9 prices the review at ~1K out but gives no cap (DECISIONS 70); a full campaign
// has ~60 sections at ~40 tokens each.
export const REVIEW_MAX_TOKENS = 4000;
/** A section scoring below this for theme or age fit fails, like a `fail` verdict (DECISIONS 70). */
export const FIT_MIN = 3;

const LISTS = [
  'locations',
  'chapters',
  'npcs',
  'monsters',
  'encounters',
  'items',
  'clues',
] as const;

/**
 * Every part of the campaign holding text, keyed by its issue path (`npcs.0`), so a failing section
 * maps to a JSON Pointer for the repair. `meta` keeps only what the model writes (title, summary);
 * `shop` holds ids only. Monster numbers are left in: a reviewer may judge a fight too hard.
 */
export function reviewSections(c: Campaign): Record<string, unknown> {
  return {
    meta: { title: c.meta.title, summary: c.meta.summary },
    archetypes: c.archetypes,
    world: c.world,
    ...Object.fromEntries(LISTS.flatMap((k) => c[k].map((v, i) => [`${k}.${i}`, v]))),
    ending: c.ending,
  };
}

/**
 * L7's user message: the request, the theme and age rules worked out in code, the keys to review,
 * then those sections (all of them, or `only` these: a part regeneration's part, H6, or the ones a
 * first reply missed, B22).
 */
export function reviewMessage(i: GenerationInputs, c: Campaign, only?: string[]): string {
  const all = reviewSections(c);
  const sections = only ? Object.fromEntries(only.map((k) => [k, all[k]])) : all;
  const keys = Object.keys(sections);
  const t = THEMES[i.themeId];
  const age = AGE_GROUPS[i.ageGroup];
  return [
    gateText(i),
    [
      `Theme: ${t.name}. Framing: ${t.framing}. Safety rules: ${t.safetyRules.join('; ')}.`,
      `Ages ${age.minAge}–${age.maxAge}. Scariness: ${age.scariness.text}.${age.monsterNote ? ` ${age.monsterNote}.` : ''} Tone: ${i.tone}.`,
    ].join('\n'),
    `Review these ${keys.length} sections: ${keys.join(', ')}.`,
    `<campaign_sections>\n${escapeTags(JSON.stringify(sections))}\n</campaign_sections>`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export type ReviewResult = {
  problems: Problem[];
  /** Averages over every section, one decimal: shown to the parent at approval (§12). */
  scores: { themeFit: number; ageFit: number };
};

type Row = GenerationReview['sections'][number];

/**
 * The review's rows as problems (one per failing section, its note for the repair only) and scores,
 * plus the `missing` sections no row covered, which never pass (DECISIONS 70). A key not in
 * `sections` reviews nothing; a section with several rows takes the worst of them (B22).
 */
export function readReview(
  sections: string[],
  r: GenerationReview,
): ReviewResult & { missing: string[] } {
  const by = new Map<string, Row>();
  for (const row of r.sections) {
    if (!sections.includes(row.section)) continue;
    const had = by.get(row.section);
    const worst = had?.verdict === 'fail' ? had : row.verdict === 'fail' || !had ? row : had;
    by.set(row.section, {
      ...worst,
      themeFit: Math.min(row.themeFit, had?.themeFit ?? 5),
      ageFit: Math.min(row.ageFit, had?.ageFit ?? 5),
    });
  }
  const rows = sections.flatMap((s) => by.get(s) ?? []);
  const problems = rows.flatMap((s): Problem[] => {
    const code =
      s.verdict === 'fail'
        ? (s.category ?? 'other')
        : s.themeFit < FIT_MIN
          ? 'theme-fit'
          : s.ageFit < FIT_MIN
            ? 'age-fit'
            : null;
    if (!code) return [];
    const detail = `failed the safety and quality review (${code}; theme fit ${s.themeFit}/5, age fit ${s.ageFit}/5)${s.note ? `: ${s.note}` : ''}`;
    return [{ code, path: s.section, detail }];
  });
  const avg = (k: 'themeFit' | 'ageFit') =>
    Math.round((rows.reduce((t, s) => t + s[k], 0) / Math.max(rows.length, 1)) * 10) / 10;
  return {
    problems,
    scores: { themeFit: avg('themeFit'), ageFit: avg('ageFit') },
    missing: sections.filter((s) => !by.has(s)),
  };
}

/**
 * A part regeneration's version scores: the part's review folded into the previous version's, with
 * the part as one section of `sections` (one decimal). shortcut: assumes the replaced section scored
 * the old average, since only averages are stored; store per-section scores if that ever misleads.
 */
export function blendScores(
  before: ReviewResult['scores'],
  part: ReviewResult['scores'],
  sections: number,
): ReviewResult['scores'] {
  const mix = (a: number, b: number) => Math.round(((a * (sections - 1) + b) / sections) * 10) / 10;
  return { themeFit: mix(before.themeFit, part.themeFit), ageFit: mix(before.ageFit, part.ageFit) };
}
