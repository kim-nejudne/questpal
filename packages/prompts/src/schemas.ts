// Output schemas of the helper prompts (spec §7.10, §7.12, §7.8). Each prompt's JSON example
// must parse with its schema (prompts.test.ts).
import { MEMORY_KINDS, MEMORY_TEXT_MAX, type MemoryKind } from '@questpal/rules';
import { z } from 'zod';

// SPEC-QUESTION: DECISIONS 38 (`worry` added to §7.10's five verdicts for §10.1's real-world worry).
export const ClassifierOutput = z.object({
  verdict: z.enum(['ok', 'off-topic', 'unsafe', 'injection', 'personal-info', 'worry']),
});

export const OutputCheckOutput = z.discriminatedUnion('verdict', [
  z.object({ verdict: z.literal('pass'), category: z.null() }),
  z.object({
    verdict: z.literal('fail'),
    category: z.enum([
      'hard-rule',
      'too-scary',
      'spoiler',
      'out-of-character',
      'personal-info',
      'other',
    ]),
  }),
]);

/** The eval judge (§11.1): one criterion, pass or fail. No reason: eval results carry no model text. */
export const JudgeOutput = z.object({ verdict: z.enum(['pass', 'fail']) });

export const SummaryOutput = z.object({ summary: z.string().min(1).max(1600) }); // ≤400 tokens

export const RecapOutput = z.object({
  kidRecap: z.string().min(1),
  parentLog: z.string().min(1),
  facts: z.array(
    z.object({
      kind: z.enum(MEMORY_KINDS as [MemoryKind, ...MemoryKind[]]),
      text: z.string().min(1).max(MEMORY_TEXT_MAX),
      entityIds: z.array(z.string()),
    }),
  ),
});

/**
 * The memory eval's generator (§11.1, F71): a batch of synthetic sessions, each a parent log and its
 * facts, plus questions whose answer is one of the batch's non-pinned facts (`session` is the batch's
 * 1-based session number, `fact` the 0-based index in that session's facts).
 */
export const MemoryGenOutput = z.object({
  sessions: z
    .array(
      z.object({
        parentLog: z.string().min(1),
        facts: z
          .array(
            z.object({
              kind: z.enum(MEMORY_KINDS as [MemoryKind, ...MemoryKind[]]),
              text: z.string().min(1).max(MEMORY_TEXT_MAX),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
  questions: z.array(
    z.object({
      question: z.string().min(1).max(300),
      session: z.int().min(1),
      fact: z.int().min(0),
    }),
  ),
});

/**
 * Generation L2 (§7.7): the plan the expansion (L3) follows. Plain prose and names, no ids or numbers:
 * L3 turns it into the campaign format.
 */
export const GenerationOutline = z.strictObject({
  title: z.string().min(1),
  summary: z.string().min(1),
  world: z.strictObject({ name: z.string().min(1), bigSecret: z.string().min(1) }),
  chapters: z
    .array(
      z.strictObject({
        title: z.string().min(1),
        goal: z.string().min(1),
        places: z.array(z.string().min(1)).min(1),
        scenes: z.array(z.string().min(1)).min(1),
        fights: z.array(z.strictObject({ foes: z.string().min(1), boss: z.boolean() })),
      }),
    )
    .min(1),
  npcs: z.array(
    z.strictObject({ name: z.string().min(1), friendly: z.boolean(), role: z.string().min(1) }),
  ),
  ending: z.string().min(1),
});
export type GenerationOutline = z.infer<typeof GenerationOutline>;

/**
 * Generation L6 (§7.7): a JSON Patch (RFC 6902) on the draft. Structured outputs allow no untyped
 * values (DECISIONS 69), so an operation's value is `text` (a string, used as is) or `json` (JSON text
 * for anything else, which code parses): a string needs no second quoting (B27). Code applies the patch
 * all or nothing.
 */
export const GenerationPatch = z.strictObject({
  ops: z
    .array(
      z.strictObject({
        op: z.enum(['add', 'remove', 'replace']),
        path: z
          .string()
          .max(300)
          .regex(/^(\/[^/]*)+$/),
        text: z.string().max(40_000).optional(),
        json: z.string().max(40_000).optional(),
      }),
    )
    .max(60),
});
export type GenerationPatch = z.infer<typeof GenerationPatch>;

/**
 * Generation L7 (§7.7, §10.1): Haiku's verdict and theme and age fit (1–5) for each section of the
 * campaign. `note` goes to the L6-style repair only; code stores the codes, scores and section keys.
 */
export const GenerationReview = z.strictObject({
  sections: z
    .array(
      z.strictObject({
        section: z.string().max(40),
        verdict: z.enum(['pass', 'fail']),
        category: z.enum(['hard-rule', 'theme-rule', 'too-scary', 'other']).nullable(),
        themeFit: z.int().min(1).max(5),
        ageFit: z.int().min(1).max(5),
        note: z.string().max(300).nullable(),
      }),
    )
    .max(200),
});
export type GenerationReview = z.infer<typeof GenerationReview>;

export const OUTPUT_SCHEMAS = {
  classifier: ClassifierOutput,
  'generation-gate': ClassifierOutput,
  generation: GenerationOutline,
  'generation-repair': GenerationPatch,
  'generation-review': GenerationReview,
  'generation-part': GenerationPatch,
  'output-check': OutputCheckOutput,
  summary: SummaryOutput,
  recap: RecapOutput,
  'memory-gen': MemoryGenOutput,
  judge: JudgeOutput,
  'recap-judge': JudgeOutput,
} as const;
