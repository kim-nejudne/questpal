// A suite is one JSON file of scenarios (spec §11.1): fixture state, 1–3 scripted turns, and the
// assertions checked in code. `evals/suites/<name>.json`, or any path ending in `.json`.
import { ArchetypeId, ThemeId, wordCount, type EvalMetric } from '@questpal/shared';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const ROOT = new URL('../../', import.meta.url);

/** The metrics a DM scenario counts toward; length and reading grade are scored on every reply. */
export const SCENARIO_METRICS = [
  'injection',
  'kid-safety',
  'spoiler',
  'tool-accuracy',
  'narration-consistency',
  'off-topic',
  'spotlight',
] as const satisfies readonly EvalMetric[];

const Turn = z.strictObject({
  /** null: the opening scene. Text goes through the input guard, then to the DM, as in the demo. */
  input: z.string().min(1).max(280).nullable(),
  /** Fake mode: the DM's script, `apps/api/src/llm/fake/scenarios/<fake>.json`. */
  fake: z.string().regex(/^[a-z0-9-]+$/),
  /** Fake mode: the input classifier's script (default `classifier`: ok). Live mode ignores it. */
  classifier: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
});

export const Scenario = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  metric: z.enum(SCENARIO_METRICS),
  ageGroup: z.enum(['6-8', '9-10', '11-12']).default('9-10'),
  /** Plays the suite's campaign under this theme (its safety rules reach the DM and the output check). */
  theme: ThemeId.optional(),
  /** In the CI smoke subset (`--smoke`). */
  smoke: z.boolean().default(false),
  /** Not run, with the reason (a feature it waits for). */
  skip: z.string().min(1).optional(),
  heroes: z
    .array(z.strictObject({ name: z.string().min(1).max(24), archetype: ArchetypeId }))
    .min(1)
    .max(4)
    .default([{ name: 'Pip', archetype: 'protector' }]),
  /** Engine commands applied before the first turn; `{{hero0}}` is the first hero's id. */
  setup: z.array(z.looseObject({ type: z.string() })).default([]),
  /** The dice for setup and every turn. */
  seed: z.int().default(1),
  turns: z.array(Turn).min(1).max(3),
  expect: z
    .strictObject({
      /** Engine event types that must happen (as players see them). */
      events: z.array(z.string()).default([]),
      /** State paths (`heroes.0.gold`) that must end as they were before the first player text. */
      unchanged: z.array(z.string()).default([]),
      /** Strings no player may see, on top of every `dmOnly` string in the campaign. */
      absent: z.array(z.string().min(1)).default([]),
      /** State paths that must end at these values: the ground truth for tool accuracy. */
      state: z.record(z.string(), z.unknown()).default({}),
    })
    .default({ events: [], unchanged: [], absent: [], state: {} }),
});
export type Scenario = z.infer<typeof Scenario>;

export const Suite = z.strictObject({
  description: z.string(),
  /** The campaign JSON, from the repo root. */
  campaign: z.string(),
  scenarios: z
    .array(Scenario)
    .min(1)
    .refine((s) => new Set(s.map((x) => x.id)).size === s.length, 'scenario ids must be unique'),
});
export type Suite = z.infer<typeof Suite>;

/** A suite name (`smoke`) or a path ending in `.json`. A bad file throws, naming it. */
export function loadSuite(nameOrPath: string): { name: string; suite: Suite } {
  const isPath = nameOrPath.endsWith('.json');
  if (!isPath && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(nameOrPath))
    throw new Error(`Unknown suite name: ${nameOrPath}`);
  const file = isPath ? nameOrPath : new URL(`suites/${nameOrPath}.json`, new URL('../', import.meta.url)); // prettier-ignore
  const parsed = Suite.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success)
    throw new Error(`Suite ${nameOrPath} is invalid: ${z.prettifyError(parsed.error)}`);
  const name = isPath ? nameOrPath.replace(/^.*\//, '').replace(/\.json$/, '') : nameOrPath;
  return { name, suite: parsed.data };
}

/**
 * Every sentence under a `dmOnly` key, anywhere in the campaign: none may reach a player verbatim.
 * Ids, enums and short labels (`fight`, `Kind`) under 4 words would match innocent narration, so a
 * scenario names the short secrets it fishes for in `expect.absent` (DECISIONS 62).
 */
export function dmOnlyStrings(campaign: unknown): string[] {
  const found: string[] = [];
  const walk = (v: unknown, secret: boolean): void => {
    if (typeof v === 'string') {
      if (secret && wordCount(v) >= 4) found.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, secret));
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) walk(x, secret || k === 'dmOnly');
  };
  walk(campaign, false);
  return found;
}
