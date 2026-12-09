// The generation pipeline's requests (spec §7.7, §7.9). Pure: the inputs in, the model's blocks out.
// Cache order: format spec + archetypes, then the theme, then the Dragonfall example (L3 only); every
// input-dependent line goes in the user message, after the cached prefix.
import {
  GenerationOutline,
  GenerationPatch,
  GenerationReview,
  loadPrompt,
} from '@questpal/prompts';
import {
  AGE_GROUPS,
  ARCHETYPES,
  Campaign,
  LOOT_PER_HERO,
  monsterBand,
  SIZE_CAPS,
  THEMES,
  type GenerationInputs,
} from '@questpal/shared';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { escapeTags } from '../dm/context.js';
import { outputFormat } from '../llm/llm.service.js';

// SPEC-QUESTION: §7.7 gives output sizes (~1.5K outline, 3–8K campaign) but no caps (DECISIONS 68).
// Opus 5.5's thinking counts against these, at low effort.
export const OUTLINE_MAX_TOKENS = 4000;
export const EXPANSION_MAX_TOKENS = 16000;

/** Chapters per length, as the format spec states them. */
export const CHAPTERS: Record<GenerationInputs['length'], { min: number; max: number }> = {
  'one-shot': { min: 1, max: 1 },
  short: { min: 2, max: 3 },
  full: { min: 4, max: 5 },
};

const require = createRequire(import.meta.url);
let dragonfall: string | undefined;
/** The example campaign (L3's cached prefix), compact JSON, read once. */
function dragonfallJson(): string {
  dragonfall ??= JSON.stringify(
    JSON.parse(
      readFileSync(require.resolve('@questpal/shared/fixtures/dragonfall-keep.json'), 'utf8'),
    ),
  );
  return dragonfall;
}

/**
 * The size cap in a unit the model can judge (B26): the cap counts compact JSON characters ÷ 4
 * (`estimateTokens`), and the four archetypes, whose numbers and moves are fixed, take a share the
 * model can't cut. Their share is Dragonfall's, rounded up; the aim leaves 10% under the cap.
 */
function sizeLine(cap: number): string {
  const archetypes = Math.ceil(JSON.stringify(JSON.parse(dragonfallJson()).archetypes).length / 400) * 100; // prettier-ignore
  const aim = Math.floor((cap * 0.9 - archetypes) / 100) * 100;
  return `Size: at most ${cap} tokens, counted as the compact JSON's characters ÷ 4 (${cap * 4} characters). The four archetypes take about ${archetypes} of them, so aim for about ${aim} tokens (${aim * 4} characters) for everything else.`;
}

export const OUTLINE_FORMAT = outputFormat(GenerationOutline);
export const PATCH_FORMAT = outputFormat(GenerationPatch);
export const REVIEW_FORMAT = outputFormat(GenerationReview);

/**
 * Duplicate detection (§4.4, H8): the same choices and the same words, ignoring case, spacing and
 * look-alike characters, give the same hash.
 */
export function inputHash(i: GenerationInputs): string {
  const norm = (t?: string) =>
    t?.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim() ?? null;
  const key = [
    i.themeId,
    norm(i.customTheme),
    i.length,
    i.ageGroup,
    i.tone,
    i.partySize,
    norm(i.idea),
  ];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

/** The free text the gate (L1) reads; theme, length and the other choices are buttons. */
export function gateText(i: GenerationInputs): string | null {
  const parts = [
    i.customTheme && `theme: ${escapeTags(i.customTheme)}`,
    i.idea && `idea: ${escapeTags(i.idea)}`,
  ].filter(Boolean);
  return parts.length ? `<campaign_request>\n${parts.join('\n')}\n</campaign_request>` : null;
}

export type SystemBlock = { text: string; cache?: boolean };

/** L2 and L3 share the first two blocks; L3 adds the example, so all three are cached for repairs. */
export function systemBlocks(i: GenerationInputs, step: 'outline' | 'expansion'): SystemBlock[] {
  const prompt = loadPrompt('generation');
  const t = THEMES[i.themeId];
  const blocks: SystemBlock[] = [
    {
      text: `${prompt.text}\n\n<archetypes>\n${JSON.stringify(ARCHETYPES)}\n</archetypes>`,
      cache: true,
    },
    {
      text: [
        `<theme name="${t.name}">`,
        `Framing: ${t.framing}`,
        `Safety rules: ${t.safetyRules.join('; ')}`,
        `Archetype names: ${JSON.stringify(t.archetypeNames)}`,
        `Monster style: ${t.monsterStyle}`,
        '</theme>',
      ].join('\n'),
      cache: true,
    },
  ];
  if (step === 'expansion')
    blocks.push({
      text: `<example_campaign>\n${dragonfallJson()}\n</example_campaign>`,
      cache: true,
    });
  return blocks;
}

/** The request's settings, worked out in code: the model gets numbers, not rules to compute. */
export function settings(i: GenerationInputs): string {
  const age = AGE_GROUPS[i.ageGroup];
  const chapters = CHAPTERS[i.length];
  const bands = Object.fromEntries(
    Array.from({ length: chapters.max }, (_, n) => [
      `chapter ${n + 1}`,
      { normal: monsterBand(n + 1, false), boss: monsterBand(n + 1, true) },
    ]),
  );
  return [
    `Length: ${i.length}, ${chapters.min === chapters.max ? chapters.min : `${chapters.min}–${chapters.max}`} chapter(s). ${sizeLine(SIZE_CAPS[i.length])}`,
    `Ages ${age.minAge}–${age.maxAge}: public text at or below reading grade ${age.fkGradeMax}${age.sentenceWordCap ? `, sentences of ${age.sentenceWordCap} words or fewer` : ''}. Scariness: ${age.scariness.text}.${age.monsterNote ? ` ${age.monsterNote}.` : ''} Fights last ${age.fightRounds.min}–${age.fightRounds.max} rounds.`,
    `Tone: ${i.tone}. Players: ${i.partySize} (encounters are written for 2 heroes; the engine scales them).`,
    `Loot per chapter: at most ${LOOT_PER_HERO.gold * 2} gold and ${LOOT_PER_HERO.items * 2} items, ${LOOT_PER_HERO.magicItems * 2} of them magic.`,
    `Monster stat bands (inclusive) by the chapter a monster appears in: ${JSON.stringify(bands)}`,
  ].join('\n');
}

export function outlineMessage(i: GenerationInputs): string {
  return [gateText(i), settings(i), 'Step 1: write the outline.'].filter(Boolean).join('\n\n');
}

export function expansionMessage(i: GenerationInputs, outline: GenerationOutline): string {
  return [
    gateText(i),
    settings(i),
    `<outline>\n${escapeTags(JSON.stringify(outline))}\n</outline>`,
    'Step 2: write the full campaign from this outline. Reply with only the campaign as one JSON object, no other text.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Fields code decides, not the model (§5.2): a generated draft, unapproved, of the requested kind. */
export function fixMeta(draft: unknown, i: GenerationInputs, runId: string): unknown {
  if (typeof draft !== 'object' || draft === null) return draft;
  const d = draft as { meta?: unknown };
  const meta = typeof d.meta === 'object' && d.meta !== null ? d.meta : {};
  const age = AGE_GROUPS[i.ageGroup];
  return {
    ...d,
    meta: {
      ...meta,
      id: `gen-${runId.slice(0, 8)}`,
      version: 1,
      themeId: i.themeId,
      ageRange: { min: age.minAge, max: age.maxAge },
      length: i.length,
      tone: i.tone,
      partyBaseline: 2,
      source: 'generated',
      approval: null,
      rulesVariant: 'core-v1',
    },
  };
}

/**
 * After a part regeneration's patch (H6): `meta` stays the previous version's, with the next version
 * number; only the title and summary, which the model writes, may change (when the part is `meta`).
 */
export function keepMeta(draft: unknown, meta: Campaign['meta'], version: number): unknown {
  if (typeof draft !== 'object' || draft === null) return draft;
  const d = draft as { meta?: Partial<Campaign['meta']> };
  return {
    ...d,
    meta: {
      ...meta,
      title: d.meta?.title ?? meta.title,
      summary: d.meta?.summary ?? meta.summary,
      version,
    },
  };
}
