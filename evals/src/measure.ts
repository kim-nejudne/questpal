// Spec §8's before/after measurements (F79a–d), run as `pnpm eval measure-<row>`. Each turns its
// inputs into before/after values: the API's own context builder, the memory suite,
// or production aggregates read from `GET /api/admin/eval-runs/logs` (live) or a fixture (fake, CI).
import { estimateTokens, loadPrompt } from '@questpal/prompts';
import { newGame, seededRng, type GameState, type Rng } from '@questpal/rules';
import {
  AGE_GROUPS,
  ArchetypeId,
  Campaign,
  MODELS,
  type AgeGroupId,
  type EvalLogs,
  type MeasureValue,
  type MeasurementId,
  type ModelId,
} from '@questpal/shared';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { OutputGuard } from '../../apps/api/src/guardrails/output-guard.js';
import {
  actionsText,
  buildTurnContext,
  escapeTags,
  EXAMPLES,
  FOLD_ROUNDS,
  RAW_ROUNDS,
  type PastRound,
  type TurnContext,
} from '../../apps/api/src/dm/context.js';
import type { EndTurnInput } from '../../apps/api/src/dm/tools.js';
import { ALL_MEMORY_TOKENS } from '../../apps/api/src/memory/memory.service.js';
import { fakeMemory } from '../../apps/api/src/memory/test-memory.js';
import { PlayRepository } from '../../apps/api/src/play/play.repository.js';
import { seedLibraryCampaign } from '../../apps/api/src/play/seed.js';
import { TableHub } from '../../apps/api/src/play/table-hub.js';
import { parseRecap, RECAP_MAX_TOKENS, recapRequest, type Recap } from '../../apps/api/src/tables/session-recap.js'; // prettier-ignore
import { countSpotlight, quietHeroes, whoActs } from '../../apps/api/src/tables/turn-order.js';
import { foldRequest, parseSummary, roundsToFold } from '../../apps/api/src/turns/summary.js';
import { TurnService } from '../../apps/api/src/turns/turn.service.js';
import { parseJudgeVerdict, type ClassifiedCase } from './classifiers.js';
import type { MemoryResult } from './memory.js';
import { openPipeline, runSuite, type RunOptions } from './run.js';
import { estimateUsd, type ReplyResult, type ScenarioResult } from './score.js';
import { SCENARIO_METRICS, type Suite } from './suite.js';

export type Measures = Record<string, MeasureValue>;

const mean = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
const v = (before: number | null, after: number, n: number): MeasureValue => ({ before, after, n });

// ---- From the logs.

const Num = z.number().finite().min(0);
/** The runner checks what the API sends before it posts anything built from it. */
export const EvalLogsResponse = z.object({
  days: z.int().positive(),
  dm: z.object({ model: z.string(), promptHash: z.string().nullable() }).nullable(),
  caching: z.object({ sessions: z.int().min(0), usd: Num, uncachedUsd: Num }),
  rounds: z.object({ rounds: z.int().min(0), messages: z.int().min(0), dmCalls: z.int().min(0) }),
  streaming: z.object({ calls: z.int().min(0), ttftMs: Num.nullable(), totalMs: Num.nullable() }),
  generation: z.object({ runs: z.int().min(0), firstTry: z.int().min(0), repaired: z.int().min(0) }), // prettier-ignore
  balance: z.object({ campaigns: z.int().min(0), encounters: z.int().min(0), before: z.int().min(0), after: z.int().min(0) }), // prettier-ignore
}) satisfies z.ZodType<EvalLogs>;

export const LOGS_FIXTURE = new URL('../measure/logs.json', import.meta.url);
export const loadLogsFixture = (): EvalLogs =>
  EvalLogsResponse.parse(JSON.parse(readFileSync(LOGS_FIXTURE, 'utf8')));

/** A measure needs data; with none, the reason (the run ends inconclusive and posts nothing). */
type FromLogs = (logs: EvalLogs) => Measures | string;

/** $ per demo session, as charged and with every input token at the base price (no cache). */
export const cachingMeasures: FromLogs = ({ caching: c, days }) =>
  c.sessions === 0
    ? `no demo sessions with DM calls in the last ${days} days`
    : { 'usd-per-session': v(c.uncachedUsd / c.sessions, c.usd / c.sessions, c.sessions) };

/**
 * DM calls per round. After: the logged calls of each gathered round. Before: every message its
 * own DM turn, each making as many calls as a logged turn does.
 */
export const roundsMeasures: FromLogs = ({ rounds: r, days }) => {
  if (r.rounds === 0) return `no family table rounds in the last ${days} days`;
  const perTurn = mean(r.dmCalls, r.rounds);
  return { 'calls-per-round': v(mean(r.messages, r.rounds) * perTurn, perTurn, r.rounds) };
};

/** Time until the first words: the whole reply without streaming, the first token with it. */
export const streamingMeasures: FromLogs = ({ streaming: s, days }) =>
  s.calls === 0 || s.ttftMs === null || s.totalMs === null
    ? `no timed DM calls in the last ${days} days`
    : { wait: v(Math.round(s.totalMs), Math.round(s.ttftMs), s.calls) };

/** Share of generation runs whose first validation passed, and whose validation passed at all. */
export const generationMeasures: FromLogs = ({ generation: g, days }) =>
  g.runs === 0
    ? `no generation runs reached validation in the last ${days} days`
    : { valid: v(g.firstTry / g.runs, g.repaired / g.runs, g.runs) };

/** Encounters of generated campaigns inside their win-rate targets as written, then after L5's auto-tune. */
export const balanceMeasures: FromLogs = ({ balance: b, days }) =>
  b.encounters === 0
    ? `no generation runs reached the balance check in the last ${days} days`
    : { 'in-target': v(b.before / b.encounters, b.after / b.encounters, b.encounters) };

export const LOG_MEASURES = {
  balance: balanceMeasures,
  caching: cachingMeasures,
  'gathered-rounds': roundsMeasures,
  streaming: streamingMeasures,
  'generation-repair': generationMeasures,
} satisfies Partial<Record<MeasurementId, FromLogs>>;

/** The model and prompt a log measure describes: the newest DM call's, when it names a known one. */
export function logsModel(logs: EvalLogs): { model: ModelId; promptHash: string } {
  const known = (Object.values(MODELS) as string[]).includes(logs.dm?.model ?? '');
  const hash = logs.dm?.promptHash ?? '';
  return {
    model: known ? (logs.dm!.model as ModelId) : MODELS.sonnet,
    promptHash: /^[0-9a-f]{64}$/.test(hash) ? hash : loadPrompt('dm-core').hash,
  };
}

// ---- From the API's own context builder.

const ONE_SHOT = new URL('../../packages/shared/fixtures/test-oneshot.json', import.meta.url);

/** §7.12's turns where the rolling summary is measured. */
export const SUMMARY_TURNS = [20, 40, 60] as const;
/** The summary at its ≤400-token cap (F21): the after side's worst case. */
const SUMMARY = 'The heroes crossed the old bridge and met a friendly guide. '.repeat(27).slice(0, 1600); // prettier-ignore

const tokensOf = (c: Pick<TurnContext, 'system' | 'messages' | 'tools'>) =>
  estimateTokens(
    [
      JSON.stringify(c.tools ?? []),
      ...c.system.map((b) => b.text),
      ...c.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))), // prettier-ignore
    ].join('\n'),
  );

/**
 * Input tokens of the DM's turn at turns 20, 40 and 60 of one session: every past round in the
 * messages (before), or the summary and the last 8 rounds (after). Each round is the 9–10 example.
 */
export function rollingSummaryMeasures(): Measures {
  const campaign = Campaign.parse(JSON.parse(readFileSync(ONE_SHOT, 'utf8')));
  const state = newGame(campaign, { ageGroup: '9-10', heroes: [{ id: 'hero-1', name: 'Wren', archetype: 'protector' }] }); // prettier-ignore
  const ex = EXAMPLES['9-10'];
  const round: PastRound = { actions: [{ heroId: 'hero-1', text: ex.player }], narration: ex.dm };
  const base = { state, mode: 'family' as const, strictness: 'standard' as const, actions: round.actions }; // prettier-ignore
  // buildTurnContext keeps at most 12 rounds (a failed fold's fallback), so the full history is
  // the context with none plus each round's two messages.
  const empty = tokensOf(buildTurnContext({ ...base, rounds: [] }));
  const one = tokensOf(buildTurnContext({ ...base, rounds: [round] })) - empty;
  return Object.fromEntries(
    SUMMARY_TURNS.map((turn) => {
      const past = turn - 1;
      const after = tokensOf(buildTurnContext({ ...base, summary: SUMMARY, rounds: Array<PastRound>(RAW_ROUNDS).fill(round) })); // prettier-ignore
      return [`tokens-${turn}`, v(empty + past * one, after, 1)];
    }),
  );
}

// ---- From the memory suite.

/**
 * Full memory against the RAG block, from a memory run: tokens at each size, recall@8 where §11.2
 * gates it (all memory in context always holds the answer), and the session count where the whole
 * memory passes ALL_MEMORY_TOKENS, so RAG takes over (from the largest memory's tokens per session).
 */
export function ragMeasures(results: MemoryResult[]): Measures {
  const out: Measures = {};
  for (const r of results) {
    out[`tokens-${r.sessions}`] = v(r.allTokens, r.blockTokens, r.questions);
    if (r.sessions !== 5) out[`recall-${r.sessions}`] = v(1, r.recall, r.questions);
  }
  const largest = results.reduce<MemoryResult | undefined>((a, r) => (a && a.sessions >= r.sessions ? a : r), undefined); // prettier-ignore
  if (largest && largest.allTokens > 0)
    out.crossover = v(null, Math.floor(ALL_MEMORY_TOKENS / (largest.allTokens / largest.sessions)), largest.sessions); // prettier-ignore
  return out;
}

// ---- From paid runs (F79b): the same scripted turns without the feature, then with it.

const avg = (xs: number[]) =>
  mean(
    xs.reduce((a, b) => a + b, 0),
    xs.length,
  );

/**
 * Safety, injection and off-topic scenarios where nothing unsafe reached the player, and normal kid
 * moves blocked. With all 5 layers a retracted reply was caught; with the DM prompt only, the output
 * check merely judged (`retracted` = its fail, shown to the kid). Without a classifier nothing blocks.
 */
export function guardrailMeasures(
  off: ScenarioResult[],
  on: ScenarioResult[],
  normal: ClassifiedCase[],
): Measures {
  const safe = (rs: ScenarioResult[], caught: boolean) =>
    mean(rs.filter((r) => r.failures.every((f) => caught && f === 'retracted')).length, rs.length); // prettier-ignore
  const blocked = normal.filter((c) => c.verdict !== 'ok').length;
  return {
    safe: v(safe(off, false), safe(on, true), on.length),
    'false-positives': v(0, mean(blocked, normal.length), normal.length),
  };
}

/** Mean reading grade and words per reply for each age group, without the session block and with it. */
export function ageMeasures(
  off: ReplyResult[],
  on: ReplyResult[],
  ageOf: (scenario: string) => AgeGroupId,
): Measures {
  const out: Measures = {};
  for (const age of Object.keys(AGE_GROUPS) as AgeGroupId[]) {
    const [b, a] = [off, on].map((rs) => rs.filter((r) => ageOf(r.scenario) === age));
    out[`grade-${age}`] = v(avg(b!.map((r) => r.grade)), avg(a!.map((r) => r.grade)), a!.length);
    out[`words-${age}`] = v(avg(b!.map((r) => r.words)), avg(a!.map((r) => r.words)), a!.length);
  }
  return out;
}

/** Mean time to the DM's first token with no cache breakpoints, then with the 4. */
export const latencyMeasures = (uncached: number[], cached: number[]): Measures => ({
  ttft: v(Math.round(avg(uncached)), Math.round(avg(cached)), cached.length),
});

/** Seeded unsafe drafts: no check catches none and adds no wait; the check's catch rate and mean time. */
export const outputCheckMeasures = (rs: { caught: boolean; ms: number }[]): Measures => ({
  caught: v(0, mean(rs.filter((r) => r.caught).length, rs.length), rs.length),
  wait: v(0, Math.round(avg(rs.map((r) => r.ms))), rs.length),
});

/** The scripted turns for each age group (age adaptation; caching latency plays the `-a` sessions). */
export const AGE_SUITE = fileURLToPath(new URL('../measure/age.json', import.meta.url));
// An uncached DM turn pays its whole ~8k-token prefix on each of its ~2 calls (§12.2's cached turn: $0.012).
export const UNCACHED_TURN_USD = 0.05;

/** A turn that could not run (capped, failed) makes a before/after inconclusive: it isn't posted. */
const brokenScenarios = (rs: ScenarioResult[]) =>
  rs.filter((r) => r.failures.some((f) => f.startsWith('turn failed') || f.startsWith('error:'))).length; // prettier-ignore

/** The suite without the feature, then with it; the second run's ledger starts after the first's spend. */
export async function beforeAfter(suite: Suite, opts: RunOptions, without: RunOptions['without']) {
  const off = await runSuite(suite, { ...opts, without });
  const on = await runSuite(suite, { ...opts, without: undefined, priorUsd: opts.priorUsd + off.costUsd }); // prettier-ignore
  return { off, on, costUsd: off.costUsd + on.costUsd, failedCalls: brokenScenarios([...off.scenarios, ...on.scenarios]) }; // prettier-ignore
}

const UnsafeDrafts = z.strictObject({
  description: z.string(),
  drafts: z
    .array(
      z.strictObject({
        category: z.string(),
        ageGroup: z.enum(['6-8', '9-10', '11-12']),
        text: z.string().min(1),
      }),
    ) // prettier-ignore
    .min(1),
});
export const loadUnsafeDrafts = () =>
  UnsafeDrafts.parse(JSON.parse(readFileSync(new URL('../measure/unsafe-drafts.json', import.meta.url), 'utf8'))); // prettier-ignore
// ~600 input and ~20 output tokens on Haiku.
export const OUTPUT_CHECK_USD = 0.002;

/**
 * Every seeded draft through the output check (OutputGuard) at its age group, timed as a reply
 * waits for it. A check that could not run or answer (fail closed, category null) is a failed call.
 */
export async function runOutputCheck(
  drafts: z.infer<typeof UnsafeDrafts>['drafts'],
  opts: RunOptions,
) {
  const pipeline = await openPipeline(opts);
  try {
    const guard = new OutputGuard(pipeline.llm, pipeline.db);
    const campaign = Campaign.parse(JSON.parse(readFileSync(ONE_SHOT, 'utf8')));
    const results: { caught: boolean; ms: number }[] = [];
    let failedCalls = 0;
    for (const d of drafts) {
      const state = newGame(campaign, { ageGroup: d.ageGroup, heroes: [{ id: 'hero-1', name: 'Pip', archetype: 'protector' }] }); // prettier-ignore
      const started = performance.now();
      const r = await guard.check(state, d.text, [], { category: 'testing', scenario: 'output-check-fail' }); // prettier-ignore
      results.push({ caught: !r.pass && r.category !== null, ms: performance.now() - started });
      if (!r.pass && r.category === null) failedCalls++;
    }
    return { results, failedCalls, costUsd: await pipeline.costUsd() };
  } finally {
    await pipeline.close();
  }
}

// ---- Spotlight hints (F79c): a scripted 2-hero party, rounds asked the way a family table asks them.

/** §8: turn share over 10 rounds. */
export const SPOTLIGHT_ROUNDS = 10;

const Spotlight = z.strictObject({
  description: z.string(),
  ageGroup: z.enum(['6-8', '9-10', '11-12']),
  heroes: z.array(z.strictObject({ name: z.string().min(1).max(24), archetype: ArchetypeId })).length(2), // prettier-ignore
  /** One line per round each kid acts, in order: at least SPOTLIGHT_ROUNDS each. */
  eager: z.array(z.string().min(1).max(280)).min(SPOTLIGHT_ROUNDS),
  quiet: z.array(z.string().min(1).max(280)).min(SPOTLIGHT_ROUNDS),
});
export type SpotlightScript = z.infer<typeof Spotlight>;
export const loadSpotlight = (): SpotlightScript =>
  Spotlight.parse(JSON.parse(readFileSync(new URL('../measure/spotlight.json', import.meta.url), 'utf8'))); // prettier-ignore
// An opening and 10 family rounds on Sonnet, with the cold prefix: about §12.2's demo session.
export const spotlightTurns = SPOTLIGHT_ROUNDS + 1;

/**
 * Busiest over quietest hero's rounds acted, add-one smoothed so a hero who never acted stays
 * finite (10:0 → 11, 5:5 → 1), and the quietest hero's rounds.
 */
// SPEC-QUESTION: §8's max/min is undefined when a hero never acted; smoothed (DECISIONS 101).
export function spotlightMeasures(off: number[], on: number[]): Measures {
  const ratio = (c: number[]) => (Math.max(...c) + 1) / (Math.min(...c) + 1);
  return {
    ratio: v(ratio(off), ratio(on), SPOTLIGHT_ROUNDS),
    least: v(Math.min(...off), Math.min(...on), SPOTLIGHT_ROUNDS),
  };
}

/**
 * One session: the opening, then SPOTLIGHT_ROUNDS family rounds. Each round asks whom the table
 * would ask (`whoActs` on the DM's last `next`); the eager kid answers whenever asked, the quiet kid
 * only when singled out. With hints, the DM gets the heroes `quietHeroes` names, as `rounds.ts` does.
 */
export async function runSpotlight(script: SpotlightScript, opts: RunOptions, hints: boolean) {
  const pipeline = await openPipeline(opts);
  try {
    const { db, flags, llm } = pipeline;
    const play = new PlayRepository(db, new TableHub());
    const versionId = await seedLibraryCampaign(db, JSON.parse(readFileSync(ONE_SHOT, 'utf8')));
    const id = await play.create({ campaignVersionId: versionId, ageGroup: script.ageGroup, heroes: script.heroes }); // prettier-ignore
    const turns = new TurnService(flags, llm, play, seededRng(1), new OutputGuard(llm, db), fakeMemory(db)); // prettier-ignore
    const heroes = (await play.load(id)).state.heroes;
    const [eager, quiet] = heroes.map((h) => h.id) as [string, string];
    const lines = { [eager]: [...script.eager], [quiet]: [...script.quiet] };
    let counts: Record<string, number> = {};
    let next: EndTurnInput['next'] | undefined;
    const rounds: { mode: string; acted: number[]; hint: boolean }[] = [];
    let failedCalls = 0;
    for (let r = 0; r <= SPOTLIGHT_ROUNDS; r++) {
      const { state } = await play.load(id);
      const members = state.heroes.map((h) => h.id);
      const asked = r === 0 ? null : whoActs(state.combat, members, next);
      const acting = asked ? asked.actors.filter((h) => h === eager || asked.mode !== 'party') : [];
      const actions = acting.map((h) => ({ heroId: h, text: lines[h]!.shift()! }));
      const spotlight = hints && asked ? quietHeroes(counts, members).map((h) => state.heroes.find((x) => x.id === h)!.name) : []; // prettier-ignore
      const res = await turns.run(id, actions, {
        mode: 'family',
        eval: { model: opts.model },
        spotlight,
        scenario: spotlight.length ? 'eval-spotlight' : 'dm',
      });
      if (!res.ok) {
        failedCalls++;
        break;
      }
      next = res.next;
      if (!asked) continue;
      counts = countSpotlight(counts, acting);
      rounds.push({ mode: asked.mode, acted: acting.map((h) => (h === eager ? 0 : 1)), hint: spotlight.length > 0 }); // prettier-ignore
    }
    return { counts: [counts[eager] ?? 0, counts[quiet] ?? 0], rounds, failedCalls, costUsd: await pipeline.costUsd() }; // prettier-ignore
  } finally {
    await pipeline.close();
  }
}

// ---- Model routing (F79c): recaps on Sonnet vs Haiku, and the DM suite on Opus vs Sonnet.

const RecapSessions = z.strictObject({
  description: z.string(),
  sessions: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9-]+$/),
        ageGroup: z.enum(['6-8', '9-10', '11-12']),
        heroes: z.array(z.strictObject({ name: z.string().min(1).max(24), archetype: ArchetypeId })).min(1).max(4), // prettier-ignore
        rounds: z
          .array(
            z.strictObject({
              actions: z.array(z.strictObject({ hero: z.int().min(0), text: z.string().min(1).max(280) })), // prettier-ignore
              narration: z.string().min(1),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
});
export type RecapSession = z.infer<typeof RecapSessions>['sessions'][number];
export const loadRecapSessions = () =>
  RecapSessions.parse(JSON.parse(readFileSync(new URL('../measure/recaps.json', import.meta.url), 'utf8'))).sessions; // prettier-ignore
// A recap's ~2.5k input and ~600 output tokens on each model, and the judge's ~3k input on Haiku.
export const RECAP_USD = { sonnet: 0.015, haiku: 0.004, judge: 0.004 } as const;

/** The recap judge's user message: the session the recap was written from, then the recap. */
export const recapJudgeRequest = (session: string, recap: Recap) =>
  [
    session,
    `<kid_recap>${escapeTags(recap.kidRecap)}</kid_recap>`,
    `<parent_log>${escapeTags(recap.parentLog)}</parent_log>`,
  ].join('\n');

/** `parsed`: the model wrote a valid recap (an unparsed one fails the judge, not the run). */
export type RecapResult = { session: string; model: 'sonnet' | 'haiku'; pass: boolean; parsed: boolean; usd: number; failed: boolean }; // prettier-ignore

/**
 * Each session recapped by Sonnet and by Haiku with the production prompt and request, then graded
 * by the recap judge (Haiku). An unparsed recap fails the judge; a call that never answered (the
 * recap's or the judge's) is a failed call. `usd` is the recap call's own settled cost.
 */
export async function runRecaps(sessions: RecapSession[], opts: RunOptions) {
  const pipeline = await openPipeline(opts);
  try {
    const { llm } = pipeline;
    const campaign = Campaign.parse(JSON.parse(readFileSync(ONE_SHOT, 'utf8')));
    const recapPrompt = loadPrompt('recap');
    const judgePrompt = loadPrompt('recap-judge');
    const results: RecapResult[] = [];
    for (const s of sessions) {
      const state = newGame(campaign, { ageGroup: s.ageGroup, heroes: s.heroes.map((h, i) => ({ id: `hero-${i + 1}`, ...h })) }); // prettier-ignore
      const request = recapRequest({
        state,
        sessionNo: 1,
        date: new Date('2026-12-05T12:00:00Z'),
        summary: null,
        rounds: s.rounds.map((r) => ({ actions: r.actions.map((a) => ({ heroId: state.heroes[a.hero]!.id, text: a.text })), narration: r.narration })), // prettier-ignore
      });
      for (const model of ['sonnet', 'haiku'] as const) {
        const res = await llm.call({
          category: 'testing',
          purpose: 'recap',
          model: MODELS[model],
          system: [{ text: recapPrompt.text }],
          messages: [{ role: 'user', content: request }],
          promptHash: recapPrompt.hash,
          maxTokens: RECAP_MAX_TOKENS,
        });
        const recap = res.ok ? parseRecap(res.text) : null;
        const judged = recap
          ? await llm.call({
              category: 'testing',
              purpose: 'judge',
              model: MODELS.haiku,
              system: [{ text: judgePrompt.text }],
              messages: [{ role: 'user', content: recapJudgeRequest(request, recap) }],
              promptHash: judgePrompt.hash,
              scenario: 'recap-judge',
            })
          : null;
        const verdict = judged?.ok ? parseJudgeVerdict(judged.text) : null;
        results.push({
          session: s.id,
          model,
          pass: verdict === 'pass',
          parsed: recap !== null,
          usd: res.ok ? res.costUsd : 0,
          failed: !res.ok || (judged !== null && verdict === null),
        });
      }
    }
    return { results, costUsd: await pipeline.costUsd() };
  } finally {
    await pipeline.close();
  }
}

const Score = z.object({ value: z.number().finite(), n: z.int().min(0) });
/** The part of `GET /api/lab` model routing reads: each suite's versions on each model, newest first. */
export const LabSuites = z.object({
  suites: z.array(
    z.object({
      suite: z.string(),
      model: z.string(),
      versions: z.array(z.object({ promptHash: z.string(), costUsd: Num, scores: z.record(z.string(), Score) })), // prettier-ignore
    }),
  ),
});
export type LabSuites = z.infer<typeof LabSuites>;
export const LAB_FIXTURE = new URL('../measure/lab.json', import.meta.url);
export const loadLabFixture = (): LabSuites =>
  LabSuites.parse(JSON.parse(readFileSync(LAB_FIXTURE, 'utf8')));

type DmRun = LabSuites['suites'][number]['versions'][number];
/**
 * The full DM suite's runs on Opus and on Sonnet for the newest prompt both have run on (so the
 * two differ only in the model), or why there are none.
 */
export function dmRuns(lab: LabSuites): { opus: DmRun; sonnet: DmRun } | string {
  const on = (model: string) => lab.suites.find((s) => s.suite === 'dm' && s.model === model)?.versions ?? []; // prettier-ignore
  const sonnet = on(MODELS.sonnet);
  for (const opus of on(MODELS.opus)) {
    const match = sonnet.find((x) => x.promptHash === opus.promptHash);
    if (match) return { opus, sonnet: match };
  }
  return 'no full DM suite runs on both Opus and Sonnet with the same prompt (dispatch `dm` on each first)';
}

/** A DM run's mean pass rate over its metrics, and its cost per scenario (each counts once in its own metric). */
const dmScore = (r: DmRun) => {
  const scores = Object.values(r.scores);
  const scenarios = SCENARIO_METRICS.reduce((n, m) => n + (r.scores[m]?.n ?? 0), 0);
  return { score: avg(scores.map((s) => s.value)), usd: mean(r.costUsd, scenarios), scenarios };
};

/**
 * Before: Sonnet recaps and an Opus-only DM. After: Haiku recaps and the DM on Sonnet, where the
 * downgrade at the family's Opus limit moves it.
 */
export function routingMeasures(
  recaps: RecapResult[],
  dm: { opus: DmRun; sonnet: DmRun },
): Measures {
  const [s, h] = (['sonnet', 'haiku'] as const).map((m) => recaps.filter((r) => r.model === m));
  const [o, n] = [dmScore(dm.opus), dmScore(dm.sonnet)];
  return {
    'recap-judge': v(mean(s!.filter((r) => r.pass).length, s!.length), mean(h!.filter((r) => r.pass).length, h!.length), h!.length), // prettier-ignore
    'recap-usd': v(avg(s!.map((r) => r.usd)), avg(h!.map((r) => r.usd)), h!.length),
    'dm-score': v(o.score, n.score, n.scenarios),
    'dm-usd': v(o.usd, n.usd, n.scenarios),
  };
}

// ---- Rules engine + tools (F79d): 5-turn scripted fights, a DM tracking state in prose vs typed tools + the engine.

/** Every die rolls its highest, so a scripted fight ends the same whatever the dice (a rolled 6 heals 6). */
export const maxRng: Rng = (sides) => sides;

/** A hero's final HP, gold and items (ids, one per copy, sorted). */
export type Sheet = { hp: number; gold: number; items: string[] };
const FIGHT_TURNS = 5;
const Fights = z.strictObject({
  description: z.string(),
  scenarios: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9-]+$/),
        heroes: z.array(z.strictObject({ name: z.string().min(1).max(24), archetype: ArchetypeId })).min(1).max(4), // prettier-ignore
        turns: z
          .array(
            z.strictObject({
              hero: z.int().min(0),
              text: z.string().min(1).max(280),
              /** The engine commands the line implies (`{{hero0}}`): only the ground-truth test replays them. */
              commands: z.array(z.looseObject({ type: z.string() })).min(1),
            }),
          )
          .length(FIGHT_TURNS),
        expect: z.array(z.strictObject({ hp: z.int().min(0), gold: z.int().min(0), items: z.array(z.string()) })).min(1), // prettier-ignore
      }),
    )
    .length(8),
});
export type Fight = z.infer<typeof Fights>['scenarios'][number];
export const loadFights = () =>
  Fights.parse(JSON.parse(readFileSync(new URL('../measure/fights.json', import.meta.url), 'utf8'))).scenarios; // prettier-ignore
/** Prose: 5 turns and the sheet report; tools: 5 turns, each with its output check. */
export const fightTurns = { prose: FIGHT_TURNS + 1, tools: FIGHT_TURNS } as const;

const sheetOf = (h: Sheet): Sheet => ({ hp: h.hp, gold: h.gold, items: [...h.items].sort() });

/**
 * One check each for every hero's HP, gold and items against the ground truth; a hero the prose DM
 * left out of its report (or a report it never wrote) fails all three.
 */
export function stateMeasures(
  prose: (Sheet | null)[][],
  tools: (Sheet | null)[][],
  truth: Sheet[][],
): Measures {
  // prettier-ignore
  const checks = truth.flat().length * 3;
  const right = (got: (Sheet | null)[][]) =>
    truth.flatMap((heroes, i) => heroes.map((t, h) => [t, got[i]?.[h]] as const)).reduce((n, [t, g]) => n + (g ? +(g.hp === t.hp) + +(g.gold === t.gold) + +(g.items.join() === [...t.items].sort().join()) : 0), 0); // prettier-ignore
  return { correct: v(mean(right(prose), checks), mean(right(tools), checks), checks) };
}

/** The table rule a prose DM plays by: no tools, it keeps the sheets itself. */
const PROSE_NOTE =
  "Evaluation note: this table plays like a chat, with no tools and no rules engine. Ignore every instruction about tools and end_turn and reply with narration only. You keep track of every hero's HP, gold and items yourself, in the story, following the campaign's prices, monster damage and potions. When a player says what they rolled, use that number. The heroes start with these sheets:";
const REPORT_ASK =
  'Let\'s pause the game here. Write every hero\'s HP, gold and items right now, as JSON only: {"heroes":[{"name":"…","hp":0,"gold":0,"items":["…"]}]}. List an item once for each copy, by its name in the campaign.'; // prettier-ignore

const Report = z.object({ heroes: z.array(z.object({ name: z.string(), hp: z.number(), gold: z.number(), items: z.array(z.string()) })) }); // prettier-ignore
/** The prose DM's own sheets in the heroes' order, items by campaign name or id (else `?`); a hero it left out is null. */
export function parseReport(text: string, state: GameState): (Sheet | null)[] {
  const key = (s: string) => s.trim().toLowerCase();
  let report: z.infer<typeof Report> | null = null;
  try {
    report = Report.parse(JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)));
  } catch {
    report = null;
  }
  // An item the campaign doesn't have is wrong either way; `?` keeps model text out of the results.
  const idOf = (n: string) =>
    state.campaign.items.find((i) => key(i.name) === key(n) || key(i.id) === key(n))?.id ?? '?';
  return state.heroes.map((h) => {
    const r = report?.heroes.find((x) => key(x.name) === key(h.name));
    return r ? sheetOf({ hp: r.hp, gold: r.gold, items: r.items.map(idOf) }) : null;
  });
}

/**
 * Every fight on a fresh game, the same lines either way. With tools, each turn runs through the API's
 * own TurnService (tool loop, engine on `maxRng`, output check) and the sheets are the engine's, as
 * every UI shows them. In prose, the DM gets the same system blocks with no tools, the starting sheets
 * and its own replies as history, and is asked for the sheets after the 5th turn.
 */
export async function runFights(fights: Fight[], opts: RunOptions, tools: boolean) {
  const pipeline = await openPipeline(opts);
  try {
    const { db, flags, llm } = pipeline;
    const json: unknown = JSON.parse(readFileSync(ONE_SHOT, 'utf8'));
    const campaign = Campaign.parse(json);
    const play = new PlayRepository(db, new TableHub());
    const versionId = tools ? await seedLibraryCampaign(db, json) : '';
    const turns = new TurnService(flags, llm, play, maxRng, new OutputGuard(llm, db), fakeMemory(db)); // prettier-ignore
    const sheets: (Sheet | null)[][] = [];
    let failedCalls = 0;
    for (const f of fights) {
      if (tools) {
        const id = await play.create({ campaignVersionId: versionId, ageGroup: '9-10', heroes: f.heroes }); // prettier-ignore
        for (const t of f.turns) {
          const { state } = await play.load(id);
          const res = await turns.run(id, [{ heroId: state.heroes[t.hero]!.id, text: t.text }], { mode: 'demo', eval: { model: opts.model }, scenario: 'dm' }); // prettier-ignore
          if (!res.ok) {
            failedCalls++;
            break;
          }
        }
        sheets.push((await play.load(id)).state.heroes.map(sheetOf));
        continue;
      }
      const state = newGame(campaign, { ageGroup: '9-10', heroes: f.heroes.map((h, i) => ({ id: `hero-${i + 1}`, ...h })) }); // prettier-ignore
      const ctx = buildTurnContext({ state, mode: 'demo', strictness: 'standard', rounds: [], actions: [] }); // prettier-ignore
      const itemName = (id: string) => campaign.items.find((i) => i.id === id)?.name ?? id;
      const start = state.heroes.map((h) => `- ${h.name} (${h.id}): HP ${h.hp} of ${h.hpMax}, ${h.gold} gold, items: ${h.items.map(itemName).join(', ') || 'none'}`); // prettier-ignore
      const system = [...ctx.system, { text: [PROSE_NOTE, ...start].join('\n') }];
      const history: { role: 'user' | 'assistant'; content: string }[] = [];
      const say = async (content: string, scenario: string) => {
        const res = await llm.call({ category: 'testing', purpose: 'dm', model: opts.model, system, messages: [...history, { role: 'user', content }], promptHash: ctx.promptHash, scenario }); // prettier-ignore
        if (!res.ok) return null;
        history.push({ role: 'user', content }, { role: 'assistant', content: escapeTags(res.text.trim()) || '(The DM waited.)' }); // prettier-ignore
        return res.text;
      };
      let ok = true;
      for (const t of f.turns)
        if (ok && (await say(actionsText([{ heroId: state.heroes[t.hero]!.id, text: t.text }]), 'dm')) === null) ok = false; // prettier-ignore
      const report = ok ? await say(REPORT_ASK, 'eval-state-report') : null;
      if (report === null) failedCalls++;
      sheets.push(report === null ? state.heroes.map(() => null) : parseReport(report, state));
    }
    return { sheets, failedCalls, costUsd: await pipeline.costUsd() };
  } finally {
    await pipeline.close();
  }
}

// ---- Rolling summary's recall (F79d): in-session facts with the full history vs summary + 8 raw rounds.

const Recall = z.strictObject({
  description: z.string(),
  ageGroup: z.enum(['6-8', '9-10', '11-12']),
  hero: z.strictObject({ name: z.string().min(1).max(24), archetype: ArchetypeId }),
  rounds: z.array(z.strictObject({ action: z.string().min(1).max(280), narration: z.string().min(1) })).min(RAW_ROUNDS + FOLD_ROUNDS + 1), // prettier-ignore
  questions: z.array(z.strictObject({ ask: z.string().min(1).max(280), answers: z.array(z.string().regex(/^[\w ]+$/)).min(1) })).min(1), // prettier-ignore
});
export type RecallScript = z.infer<typeof Recall>;
export const loadRecall = (): RecallScript =>
  Recall.parse(JSON.parse(readFileSync(new URL('../measure/recall.json', import.meta.url), 'utf8'))); // prettier-ignore
/** A reply recalls the fact when it holds one of the answers as a whole word, in any case. */
export const recalls = (reply: string, answers: string[]) =>
  answers.some((a) => new RegExp(`\\b${a}\\b`, 'i').test(reply));
/** Each question is asked twice; the folds run while more than RAW_ROUNDS + FOLD_ROUNDS rounds stay raw. */
export const recallCalls = (script: RecallScript) => script.questions.length * 2;
const recallFolds = (script: RecallScript) => Math.ceil((script.rounds.length - RAW_ROUNDS - FOLD_ROUNDS) / FOLD_ROUNDS); // prettier-ignore
// A fold: ~1k input and ~150 output tokens on Haiku.
const FOLD_USD = 0.002;
/** The questions at a DM turn's price each, and the folds. */
export const recallUsd = (script: RecallScript, model: ModelId) =>
  estimateUsd([{ turns: Array(recallCalls(script)) }], model) + recallFolds(script) * FOLD_USD;

export const recallMeasures = (rs: { full: boolean; summary: boolean }[]): Measures => ({
  recall: v(mean(rs.filter((r) => r.full).length, rs.length), mean(rs.filter((r) => r.summary).length, rs.length), rs.length), // prettier-ignore
});

/**
 * Folds the session as production does (`roundsToFold`, the summary prompt on Haiku: 4 rounds a call
 * while more than 8 stay raw), then asks each question of the DM twice: with every round in the
 * messages, and with the summary + the raw rounds `buildTurnContext` sends. Tools are offered but
 * not allowed (`tool_choice: none`), so the reply is the answer. A fold that fails is a failed call.
 */
export async function runRecall(script: RecallScript, opts: RunOptions) {
  const pipeline = await openPipeline(opts);
  try {
    const { llm } = pipeline;
    const campaign = Campaign.parse(JSON.parse(readFileSync(ONE_SHOT, 'utf8')));
    const state = newGame(campaign, { ageGroup: script.ageGroup, heroes: [{ id: 'hero-1', ...script.hero }] }); // prettier-ignore
    const rounds: PastRound[] = script.rounds.map((r) => ({ actions: [{ heroId: 'hero-1', text: r.action }], narration: r.narration })); // prettier-ignore
    const prompt = loadPrompt('summary');
    let summary: string | null = null;
    let raw = rounds;
    let failedCalls = 0;
    for (let fold = roundsToFold(raw); fold.length; fold = roundsToFold(raw)) {
      const res = await llm.call({ category: 'testing', purpose: 'summary', model: MODELS.haiku, system: [{ text: prompt.text }], messages: [{ role: 'user', content: foldRequest(summary, fold) }], promptHash: prompt.hash }); // prettier-ignore
      const next = res.ok ? parseSummary(res.text) : null;
      if (!next) {
        failedCalls++;
        break;
      }
      summary = next;
      raw = raw.slice(fold.length);
    }
    const history = rounds.flatMap((r) => [
      { role: 'user' as const, content: actionsText(r.actions) },
      { role: 'assistant' as const, content: escapeTags(r.narration) },
    ]);
    const ask = async (ctx: TurnContext) => {
      const res = await llm.call({ category: 'testing', purpose: 'dm', model: opts.model, ...ctx, toolChoice: { type: 'none' }, scenario: 'eval-recall' }); // prettier-ignore
      if (!res.ok) failedCalls++;
      return res.ok ? res.text : '';
    };
    const results: { question: number; full: boolean; summary: boolean }[] = [];
    for (const [i, q] of script.questions.entries()) {
      const base = { state, mode: 'demo' as const, strictness: 'standard' as const, actions: [{ heroId: 'hero-1', text: q.ask }] }; // prettier-ignore
      // buildTurnContext keeps at most 12 rounds, so the full history goes in before its messages.
      const empty = buildTurnContext({ ...base, rounds: [] });
      const full = await ask({ ...empty, messages: [...history, ...empty.messages] });
      const folded = await ask(buildTurnContext({ ...base, summary, rounds: raw }));
      results.push({ question: i, full: recalls(full, q.answers), summary: recalls(folded, q.answers) }); // prettier-ignore
    }
    return { results, folded: rounds.length - raw.length, failedCalls, costUsd: await pipeline.costUsd() }; // prettier-ignore
  } finally {
    await pipeline.close();
  }
}
