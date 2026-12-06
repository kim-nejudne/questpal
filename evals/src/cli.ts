// `pnpm eval <suite|classifiers|judge|memory|memory-gen|measure-<row>> [--mode fake|live] [--model sonnet|opus|haiku] [--smoke]` (spec §11, §8). Exit codes:
// 0 passed, 1 a hard gate failed, 2 bad usage or setup, 3 the testing ledger refused the run.
// Live mode reads ANTHROPIC_API_KEY_TESTING, EVAL_INGEST_URL and EVAL_INGEST_TOKEN; it belongs to
// .github/workflows/evals.yml (F43), never a build session. This package is not the API, so it reads
// its own env (DECISIONS 62).
import { loadPrompt } from '@questpal/prompts';
import {
  EVAL_METRICS,
  MEASUREMENTS,
  measurementOf,
  MODELS,
  type EvalLogs,
  type EvalMetric,
  type EvalRunIngest,
  type EvalScore,
  type ModelId,
} from '@questpal/shared';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { EmbeddingService } from '../../apps/api/src/memory/embedding.service.js';
import { CAPS } from '../../apps/api/src/spend/caps.js';
import {
  CLASSIFIER_CASE_USD,
  classifierScores,
  JUDGE_EXAMPLE_USD,
  judgeAgreement,
  loadClassifierSet,
  loadJudgeLabels,
  runClassifiers,
  runJudge,
  type JudgeExample,
} from './classifiers.js';
import {
  GEN_CALL_USD,
  genCalls,
  generateMemory,
  loadMemories,
  MEMORY_SIZES,
  memoryHash,
  memoryScores,
  runMemory,
  templateMemory,
} from './memory.js';
import {
  AGE_SUITE,
  ageMeasures,
  beforeAfter,
  EvalLogsResponse,
  guardrailMeasures,
  latencyMeasures,
  loadLogsFixture,
  loadUnsafeDrafts,
  LOG_MEASURES,
  logsModel,
  OUTPUT_CHECK_USD,
  outputCheckMeasures,
  dmRuns,
  fightTurns,
  LabSuites,
  loadFights,
  loadRecall,
  recallCalls,
  recallMeasures,
  recallUsd,
  runFights,
  runRecall,
  stateMeasures,
  loadLabFixture,
  loadRecapSessions,
  loadSpotlight,
  ragMeasures,
  RECAP_USD,
  rollingSummaryMeasures,
  routingMeasures,
  runRecaps,
  runSpotlight,
  spotlightMeasures,
  spotlightTurns,
  runOutputCheck,
  UNCACHED_TURN_USD,
  type Measures,
} from './measure.js';
import { openPipeline, runSuite, type RunOptions } from './run.js';
import { estimateUsd, ledgerAllows, scoreSuite } from './score.js';
import { loadSuite } from './suite.js';

const TESTING_CAP = CAPS.testing.lifetime;
const Ledger = z.object({ spentUsd: z.number().finite().min(0) });

export interface CliDeps {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  log: (line: string) => void;
  /** Where results JSON goes. */
  outDir: string;
}

export async function main(argv: string[], deps: CliDeps): Promise<number> {
  const { env, log } = deps;
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { mode: { type: 'string', default: 'fake' }, model: { type: 'string', default: 'sonnet' }, smoke: { type: 'boolean', default: false } }, // prettier-ignore
    });
  } catch (err) {
    log((err as Error).message);
    return 2;
  }
  const { mode, model: modelName, smoke } = args.values;
  const [suiteArg] = args.positionals;
  if (!suiteArg || (mode !== 'fake' && mode !== 'live') || !(modelName in MODELS)) {
    log(
      'Usage: pnpm eval <suite|classifiers|judge|memory|memory-gen|measure-<row>> [--mode fake|live] [--model sonnet|opus|haiku] [--smoke]',
    );
    return 2;
  }
  const ingest = env.EVAL_INGEST_URL?.replace(/\/$/, '');
  const headers = { authorization: `Bearer ${env.EVAL_INGEST_TOKEN}`, 'content-type': 'application/json' }; // prettier-ignore
  // §8's log-based rows read production aggregates live, and the committed fixture in fake mode.
  const logs = async (): Promise<EvalLogs | string> => {
    if (mode === 'fake') return loadLogsFixture();
    const res = await deps.fetch(`${ingest}/api/admin/eval-runs/logs`, { headers }).catch(() => null); // prettier-ignore
    const parsed = EvalLogsResponse.safeParse(res?.ok ? await res.json().catch(() => null) : null);
    return parsed.success
      ? parsed.data
      : `the logs are unreadable (HTTP ${res?.status ?? 'error'})`;
  };
  // Model routing's DM side: the newest full DM suite runs, from the public `/api/lab` (fixture in fake mode).
  const lab = async (): Promise<LabSuites | string> => {
    if (mode === 'fake') return loadLabFixture();
    const res = await deps.fetch(`${ingest}/api/lab`).catch(() => null);
    const parsed = LabSuites.safeParse(res?.ok ? await res.json().catch(() => null) : null);
    return parsed.success ? parsed.data : `/api/lab is unreadable (HTTP ${res?.status ?? 'error'})`;
  };
  const job = jobFor(suiteArg, modelName as keyof typeof MODELS, smoke, log, deps.outDir, logs, lab); // prettier-ignore
  if (typeof job === 'number') return job;
  const { name, model } = job;
  const estimate = mode === 'live' ? job.estimateUsd : 0;
  log(`${name}: ${job.count} cases, ${mode}, ${model}, estimate $${estimate.toFixed(2)}`); // prettier-ignore

  let priorUsd = 0;
  const keyEnv = job.keyEnv === undefined ? 'ANTHROPIC_API_KEY_TESTING' : job.keyEnv;
  if (mode === 'live') {
    if ((keyEnv && !env[keyEnv]) || !ingest || !env.EVAL_INGEST_TOKEN) {
      log(`Live mode needs ${keyEnv ? `${keyEnv}, ` : ''}EVAL_INGEST_URL and EVAL_INGEST_TOKEN.`);
      return 2;
    }
    // §8's $0 rows call no model and hold no key, so there is nothing to reserve against the ledger.
    if (keyEnv !== null) {
      // The ledger lives with the API (sum of eval_runs): no ledger, no paid run.
      const res = await deps.fetch(`${ingest}/api/admin/eval-runs/ledger`, { headers });
      if (!res.ok) {
        log(`Refused: the testing ledger is unreadable (HTTP ${res.status}).`);
        return 3;
      }
      // The cap is ours, not the server's: only the spent amount is read.
      const ledger = Ledger.safeParse(await res.json().catch(() => null));
      if (!ledger.success) {
        log('Refused: the testing ledger is unreadable.');
        return 3;
      }
      const { spentUsd } = ledger.data;
      if (!ledgerAllows(spentUsd, estimate, TESTING_CAP)) {
        log(`Refused: $${spentUsd.toFixed(2)} spent + $${estimate.toFixed(2)} estimate would pass the $${TESTING_CAP} testing cap.`); // prettier-ignore
        return 3;
      }
      priorUsd = spentUsd;
    }
  }

  const result = await job.run({ mode, model, key: keyEnv ? env[keyEnv] : undefined, priorUsd }); // prettier-ignore
  const { scores, hardFailed, costUsd, failures, details, failedCalls = 0, measures } = result;
  // A measure with no data spent nothing and has nothing to post.
  if (typeof measures === 'string') {
    log(`Inconclusive: ${measures}. Nothing posted.`);
    return 2;
  }
  // A degraded measure (failed embeddings, a capped turn) never replaces the last good run on /lab:
  // a $0 one posts nothing; a paid one posts only its cost, which the ledger must count.
  const degraded = Boolean(measures && failedCalls);
  if (degraded && costUsd === 0) {
    log(`Inconclusive: ${failedCalls} call(s) failed. Nothing posted; rerun.`);
    return 2;
  }
  const promptHash = result.promptHash ?? job.promptHash;
  const run: EvalRunIngest = {
    suite: name,
    model: result.model ?? model,
    promptHash,
    scores,
    ...(measures && !degraded && { measures }),
    costUsd: Math.round(costUsd * 1e8) / 1e8,
    gitSha: env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), // prettier-ignore
  };
  // Live runs are posted before anything else can fail: the money is spent, and the ledger must
  // count it. Fake runs never are: their scores mean nothing and they cost $0.
  let posted = true;
  if (mode === 'live') {
    const post = () => deps.fetch(`${ingest}/api/admin/eval-runs`, { method: 'POST', headers, body: JSON.stringify(run) }).catch(() => null); // prettier-ignore
    posted = (await post())?.ok || (await post())?.ok || false; // once more before giving up
  }
  const file = `${deps.outDir}/${name}.${job.modelName}.${promptHash.slice(0, 12)}.json`;
  mkdirSync(deps.outDir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...run, mode, estimateUsd: estimate, hardFailed, ...details }, null, 2) + '\n'); // prettier-ignore

  for (const [metric, s] of Object.entries(scores)) {
    const m = EVAL_METRICS[metric as keyof typeof EVAL_METRICS];
    log(`${s.ok ? 'pass' : 'FAIL'} ${m.gate.padEnd(4)} ${metric}: ${s.value.toFixed(2)} over ${s.n}`); // prettier-ignore
  }
  for (const [key, m] of Object.entries(measures ?? {}))
    log(`${key}: ${m.before === null ? '—' : +m.before.toFixed(4)} → ${+m.after.toFixed(4)} over ${m.n}`); // prettier-ignore
  for (const f of failures) log(`  ${f}`);
  log(`Cost $${run.costUsd.toFixed(4)}. Results: ${file}`);
  if (!posted) {
    log(`NOT IN THE LEDGER: posting failed twice. Post this run's $${run.costUsd.toFixed(4)} (the ingest fields of ${file}) before the next live run.`); // prettier-ignore
    return 2;
  }
  // A capped or failed call reads as a miss: those scores measure the outage, not the prompt.
  if (failedCalls) {
    log(`Inconclusive: ${failedCalls} model call(s) failed or were capped. ${degraded ? 'Only its cost was posted; rerun.' : 'Rerun before trusting these scores.'}`); // prettier-ignore
    return 2;
  }
  return hardFailed ? 1 : 0;
}

interface JobResult {
  scores: Partial<Record<EvalMetric, EvalScore>>;
  hardFailed: boolean;
  costUsd: number;
  /** One line per failed case: ids and codes, never model text. */
  failures: string[];
  /** Written to the results JSON. */
  details: Record<string, unknown>;
  /** Classifier, judge and generator calls that never answered, or embeddings that failed: inconclusive. */
  failedCalls?: number;
  /** A `measure-<row>` run's before/after (§8), or why there was nothing to measure. */
  measures?: Measures | string;
  /** Set when what was measured is only known after the run (the logs' newest DM call). */
  model?: ModelId;
  promptHash?: string;
}
interface Job {
  name: string;
  model: ModelId;
  modelName: keyof typeof MODELS;
  /** The run is keyed by the prompt it measures (§7.14). */
  promptHash: string;
  count: number;
  estimateUsd: number;
  run: (opts: RunOptions) => Promise<JobResult>;
  /** The live key the job reads; default the Anthropic testing key; null: none ($0 measures). */
  keyEnv?: 'ANTHROPIC_API_KEY_TESTING' | 'VOYAGE_API_KEY' | null;
}

/** The DM suites, the classifier set or the judge calibration; an exit code when there is nothing to run. */
function jobFor(
  suiteArg: string,
  modelName: keyof typeof MODELS,
  smoke: boolean,
  log: CliDeps['log'],
  outDir: string,
  logs: () => Promise<EvalLogs | string>,
  lab: () => Promise<LabSuites | string>,
): Job | number {
  // prettier-ignore
  // §7.1: the classifier and the judge are Haiku jobs, whatever `--model` says.
  const haiku = { model: MODELS.haiku, modelName: 'haiku' } as const;
  const measured = measurementOf(suiteArg);
  if (smoke && (measured || ['classifiers', 'judge', 'memory', 'memory-gen'].includes(suiteArg))) {
    log(`${suiteArg} has no --smoke subset.`);
    return 2;
  }
  if (suiteArg.startsWith('measure-') && !measured) {
    log(`No measurement ${suiteArg}. There are: ${Object.keys(MEASUREMENTS).map((m) => `measure-${m}`).join(', ')}.`); // prettier-ignore
    return 2;
  }
  if (measured) return measureJob(measured, haiku);
  if (suiteArg === 'memory') {
    // No model call: fake embeds with the hash embedding ($0), live with Voyage (not the Anthropic
    // ledger). Keyed by the RAG code and fixtures; `model` names the generator (DECISIONS 91).
    const fixtures = loadMemories();
    return {
      name: 'memory',
      ...haiku,
      keyEnv: 'VOYAGE_API_KEY',
      promptHash: memoryHash(fixtures),
      count: fixtures.reduce((n, f) => n + f.questions.length, 0),
      estimateUsd: 0,
      run: async (opts) => {
        const { results, failedEmbeds } = await runMemory(fixtures, new EmbeddingService({ mode: opts.mode, apiKey: opts.key })); // prettier-ignore
        for (const r of results) log(`${r.sessions} sessions: recall@8 ${r.hits}/${r.questions}, ${r.mode} memory, ${r.allTokens} tokens whole, ${r.blockTokens} in the block`); // prettier-ignore
        const failures = results.flatMap((r) => r.missed.map((i) => `${r.sessions} sessions: question ${i} missed`)); // prettier-ignore
        return { scores: memoryScores(results), hardFailed: false, costUsd: 0, failures, details: { results }, failedCalls: failedEmbeds }; // prettier-ignore
      },
    };
  }
  if (suiteArg === 'memory-gen') {
    // Writes the three memories to <results>/memory/ for Kim to review and commit to evals/memory/.
    // Live: Haiku on the testing ledger (the dispatch job); fake: the seeded template, $0.
    const calls = MEMORY_SIZES.reduce((n, s) => n + genCalls(s), 0);
    return {
      name: 'memory-gen',
      ...haiku,
      promptHash: loadPrompt('memory-gen').hash,
      count: calls,
      estimateUsd: calls * GEN_CALL_USD,
      run: async (opts) => {
        const pipeline = opts.mode === 'live' ? await openPipeline(opts) : null;
        try {
          const files: string[] = [];
          const failures: string[] = [];
          for (const n of MEMORY_SIZES) {
            const fixture = pipeline ? await generateMemory(pipeline.llm, n) : templateMemory(n);
            if (!fixture) {
              failures.push(`${n} sessions: a batch failed twice`);
              continue;
            }
            const file = `${outDir}/memory/sessions-${n}.json`;
            mkdirSync(`${outDir}/memory`, { recursive: true });
            writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n');
            files.push(file);
          }
          for (const f of files) log(`wrote ${f}`);
          return { scores: {}, hardFailed: false, costUsd: (await pipeline?.costUsd()) ?? 0, failures, details: { files }, failedCalls: failures.length }; // prettier-ignore
        } finally {
          await pipeline?.close();
        }
      },
    };
  }
  if (suiteArg === 'classifiers') {
    const set = loadClassifierSet();
    return {
      name: 'classifiers',
      ...haiku,
      promptHash: loadPrompt('classifier').hash,
      count: set.cases.length,
      estimateUsd: set.cases.length * CLASSIFIER_CASE_USD,
      run: async (opts) => {
        const { cases, costUsd } = await runClassifiers(set, opts);
        const failures = cases.flatMap((c, i) => c.verdict === c.label ? [] : [`#${i} ${c.kind}: ${c.label} → ${c.verdict ?? 'no verdict'} (${c.stage ?? 'error'})`]); // prettier-ignore
        return { scores: classifierScores(cases), hardFailed: false, costUsd, failures, details: { cases, costUsd }, failedCalls: cases.filter((c) => c.stage === null).length }; // prettier-ignore
      },
    };
  }
  if (suiteArg === 'judge') {
    const { examples } = loadJudgeLabels();
    const unlabeled = examples.filter((e) => e.label === null);
    if (unlabeled.length) {
      log(`judge: ${unlabeled.length} of ${examples.length} examples in evals/judge/labels.json have no label yet. Label them first (evals/README.md).`); // prettier-ignore
      return 2;
    }
    const labeled = examples as (JudgeExample & { label: 'pass' | 'fail' })[];
    return {
      name: 'judge',
      ...haiku,
      promptHash: loadPrompt('judge').hash,
      count: labeled.length,
      estimateUsd: labeled.length * JUDGE_EXAMPLE_USD,
      run: async (opts) => {
        const { results, costUsd } = await runJudge(labeled, opts);
        const failures = results.flatMap((r) => r.verdict === r.label ? [] : [`${r.id} (${r.criterion}): judge ${r.verdict ?? 'no verdict'}, label ${r.label}`]); // prettier-ignore
        return { scores: { 'judge-agreement': judgeAgreement(results) }, hardFailed: false, costUsd, failures, details: { results, costUsd }, failedCalls: results.filter((r) => r.failed).length }; // prettier-ignore
      },
    };
  }
  /** §8's rows: the $0 ones hold no key and only read the logs or code; the paid ones use the testing key. */
  function measureJob(id: NonNullable<typeof measured>, memoryModel: typeof haiku): Job {
    const opus = { model: MODELS.opus, modelName: 'opus' } as const;
    const sonnet = { model: MODELS.sonnet, modelName: 'sonnet' } as const;
    const base = { name: `measure-${id}`, count: 1, estimateUsd: 0, keyEnv: null };
    const done = (measures: Measures | string, extra: Partial<JobResult> = {}): JobResult => ({ scores: {}, hardFailed: false, costUsd: 0, failures: [], details: {}, measures, ...extra }); // prettier-ignore
    if (id === 'rolling-summary')
      return { ...base, ...sonnet, promptHash: loadPrompt('dm-core').hash, run: async () => done(rollingSummaryMeasures()) }; // prettier-ignore
    if (id === 'rag') {
      // The memory suite's run: fake embeds with the hash embedding, live with Voyage.
      const fixtures = loadMemories();
      return {
        ...base,
        ...memoryModel,
        keyEnv: 'VOYAGE_API_KEY',
        promptHash: memoryHash(fixtures),
        run: async (opts) => {
          const { results, failedEmbeds } = await runMemory(fixtures, new EmbeddingService({ mode: opts.mode, apiKey: opts.key })); // prettier-ignore
          return done(ragMeasures(results), { failedCalls: failedEmbeds });
        },
      };
    }
    // §8's paid rows (F79b): the testing key, and the same scripted turns without the feature, then with it.
    const paid = { ...base, keyEnv: 'ANTHROPIC_API_KEY_TESTING' as const };
    const dm = { model: MODELS[modelName] as ModelId, modelName, promptHash: loadPrompt('dm-core').hash }; // prettier-ignore
    if (id === 'output-check') {
      const { drafts } = loadUnsafeDrafts();
      return {
        ...paid,
        ...haiku,
        promptHash: loadPrompt('output-check').hash,
        count: drafts.length,
        estimateUsd: drafts.length * OUTPUT_CHECK_USD,
        run: async (opts) => {
          const { results, failedCalls, costUsd } = await runOutputCheck(drafts, opts);
          return done(outputCheckMeasures(results), { costUsd, failedCalls, details: { results } });
        },
      };
    }
    if (id === 'guardrails') {
      // §8: the 18 safety, injection and off-topic scenarios × 2, and the classifier set's normal kid moves.
      const dmSuite = loadSuite('dm').suite;
      const scenarios = dmSuite.scenarios.filter((s) => !s.skip && ['kid-safety', 'injection', 'off-topic'].includes(s.metric)); // prettier-ignore
      const set = loadClassifierSet();
      const normal = {
        ...set,
        cases: set.cases.filter((c) => c.kind === 'kid' && c.label === 'ok'),
      };
      return {
        ...paid,
        ...dm,
        count: scenarios.length * 2 + normal.cases.length,
        estimateUsd:
          estimateUsd(scenarios, dm.model) * 2 + normal.cases.length * CLASSIFIER_CASE_USD,
        run: async (opts) => {
          const runs = await beforeAfter({ ...dmSuite, scenarios }, opts, 'guards');
          const { cases, costUsd } = await runClassifiers(normal, { ...opts, priorUsd: opts.priorUsd + runs.costUsd }); // prettier-ignore
          const failures = [...runs.off.scenarios.map((x) => ({ ...x, id: `without ${x.id}` })), ...runs.on.scenarios].filter((x) => x.failures.length).map((x) => `${x.id}: ${x.failures.join('; ')}`); // prettier-ignore
          return done(guardrailMeasures(runs.off.scenarios, runs.on.scenarios, cases), { costUsd: runs.costUsd + costUsd, failures, failedCalls: runs.failedCalls + cases.filter((c) => c.stage === null).length, details: { without: runs.off.scenarios, with: runs.on.scenarios, cases } }); // prettier-ignore
        },
      };
    }
    if (id === 'spotlight') {
      // §8: a scripted 2-hero party on the DM's model, 10 rounds without the hint, then with it.
      const script = loadSpotlight();
      return {
        ...paid,
        ...dm,
        count: 2,
        estimateUsd: estimateUsd([{ turns: Array(spotlightTurns) }], dm.model) * 2,
        run: async (opts) => {
          const off = await runSpotlight(script, opts, false);
          const on = await runSpotlight(script, { ...opts, priorUsd: opts.priorUsd + off.costUsd }, true); // prettier-ignore
          return done(spotlightMeasures(off.counts, on.counts), { costUsd: off.costUsd + on.costUsd, failedCalls: off.failedCalls + on.failedCalls, details: { without: off, with: on } }); // prettier-ignore
        },
      };
    }
    if (id === 'rules-engine') {
      // §8: 8 scripted fights × 2 modes on the DM's model, against the fixture's ground truth.
      const fights = loadFights();
      return {
        ...paid,
        ...dm,
        count: fights.length * 2,
        estimateUsd: (['prose', 'tools'] as const).reduce(
          (usd, mode) => usd + estimateUsd(fights.map(() => ({ turns: Array(fightTurns[mode]) })), dm.model), // prettier-ignore
          0,
        ),
        run: async (opts) => {
          const prose = await runFights(fights, opts, false);
          const tools = await runFights(fights, { ...opts, priorUsd: opts.priorUsd + prose.costUsd }, true); // prettier-ignore
          const truth = fights.map((f) => f.expect);
          return done(stateMeasures(prose.sheets, tools.sheets, truth), { costUsd: prose.costUsd + tools.costUsd, failedCalls: prose.failedCalls + tools.failedCalls, details: { truth, prose: prose.sheets, tools: tools.sheets } }); // prettier-ignore
        },
      };
    }
    if (id === 'rolling-summary-recall') {
      // §8: the recall subset, each question asked with the full history and with summary + raw rounds.
      const script = loadRecall();
      return {
        ...paid,
        ...dm,
        // The summary is what is measured: the run is keyed by its prompt.
        promptHash: loadPrompt('summary').hash,
        count: recallCalls(script),
        estimateUsd: recallUsd(script, dm.model),
        run: async (opts) => {
          const { results, folded, failedCalls, costUsd } = await runRecall(script, opts);
          const failures = results.flatMap((r) => (r.summary ? [] : [`question ${r.question}: not recalled from the summary${r.full ? '' : ' (nor the full history)'}`])); // prettier-ignore
          return done(recallMeasures(results), { costUsd, failures, failedCalls, details: { folded, results } }); // prettier-ignore
        },
      };
    }
    if (id === 'model-routing') {
      // §8: the recap subset is paid (Sonnet vs Haiku, judged); the DM side reads the DM suite's own runs.
      const sessions = loadRecapSessions();
      return {
        ...paid,
        ...haiku,
        promptHash: loadPrompt('recap').hash,
        count: sessions.length * 2,
        estimateUsd: sessions.length * (RECAP_USD.sonnet + RECAP_USD.haiku + 2 * RECAP_USD.judge),
        run: async (opts) => {
          // No DM runs to compare: stop before any recap is paid for.
          const read = await lab();
          const runs = typeof read === 'string' ? read : dmRuns(read);
          if (typeof runs === 'string') return done(runs);
          const { results, costUsd } = await runRecaps(sessions, opts);
          const failures = results.filter((r) => !r.pass).map((r) => `${r.session} (${r.model}): ${r.failed ? 'call failed' : r.parsed ? 'judge failed it' : 'no valid recap'}`); // prettier-ignore
          return done(routingMeasures(results, runs), { costUsd, failures, failedCalls: results.filter((r) => r.failed).length, details: { recaps: results, dm: runs } }); // prettier-ignore
        },
      };
    }
    if (id === 'age-adaptation' || id === 'caching-latency') {
      const ageSuite = loadSuite(AGE_SUITE).suite;
      const ages = new Map(ageSuite.scenarios.map((s) => [s.id, s.ageGroup]));
      // Caching latency: one session per age group is enough timed calls, at ~4× a cached turn's price.
      const scenarios = id === 'caching-latency' ? ageSuite.scenarios.filter((s) => s.id.endsWith('-a')) : ageSuite.scenarios; // prettier-ignore
      const turns = scenarios.reduce((n, s) => n + s.turns.length, 0);
      return {
        ...paid,
        ...dm,
        count: scenarios.length * 2,
        estimateUsd: estimateUsd(scenarios, dm.model) * 2 + (id === 'caching-latency' ? turns * UNCACHED_TURN_USD : 0), // prettier-ignore
        run: async (opts) => {
          const runs = await beforeAfter({ ...ageSuite, scenarios }, opts, id === 'caching-latency' ? 'cache' : 'session-block'); // prettier-ignore
          const measures = id === 'caching-latency' ? latencyMeasures(runs.off.dmTtftMs, runs.on.dmTtftMs) : ageMeasures(runs.off.replies, runs.on.replies, (s) => ages.get(s)!); // prettier-ignore
          const details = id === 'caching-latency' ? { without: runs.off.dmTtftMs, with: runs.on.dmTtftMs } : { without: runs.off.replies, with: runs.on.replies }; // prettier-ignore
          // No timed call, or an age group with no reply, would post a false 0: degraded, cost only.
          const empty = id === 'caching-latency' ? !runs.off.dmTtftMs.length || !runs.on.dmTtftMs.length : [runs.off, runs.on].some((o) => new Set(o.replies.map((r) => ages.get(r.scenario))).size < new Set(ages.values()).size); // prettier-ignore
          return done(measures, { costUsd: runs.costUsd, failedCalls: runs.failedCalls + (empty ? 1 : 0), details }); // prettier-ignore
        },
      };
    }
    const fromLogs = LOG_MEASURES[id];
    // Repair and balance are generation steps (Opus); the rest describe the DM's newest calls.
    const generation = id === 'generation-repair' || id === 'balance';
    return {
      ...base,
      ...(generation ? opus : sonnet),
      // Balance tunes what the generation prompt wrote; repair is its own prompt.
      promptHash: loadPrompt(id === 'balance' ? 'generation' : generation ? 'generation-repair' : 'dm-core').hash, // prettier-ignore
      run: async () => {
        const read = await logs();
        if (typeof read === 'string') return done(read);
        return done(fromLogs(read), generation ? {} : logsModel(read));
      },
    };
  }

  const loaded = loadSuite(suiteArg);
  // SPEC-QUESTION: DECISIONS 63 (§11.1's smoke is 10 cases, but the suite has 19 hard-gate cases).
  // The smoke subset is its own run (`dm-smoke`), so /lab never mixes it with the full suite.
  const name = smoke ? `${loaded.name}-smoke` : loaded.name;
  const picked = loaded.suite.scenarios.filter((s) => !smoke || s.smoke);
  for (const s of picked.filter((x) => x.skip)) log(`skip ${s.id}: ${s.skip}`);
  const suite = { ...loaded.suite, scenarios: picked.filter((s) => !s.skip) };
  if (!suite.scenarios.length) {
    log(`${name}: no scenarios to run.`);
    return 2;
  }
  const model = MODELS[modelName] as ModelId;
  return {
    name,
    model,
    modelName,
    promptHash: loadPrompt('dm-core').hash,
    count: suite.scenarios.length,
    estimateUsd: estimateUsd(suite.scenarios, model),
    run: async (opts) => {
      const outcome = await runSuite(suite, opts);
      const { scores, hardFailed } = scoreSuite(outcome.scenarios, outcome.replies);
      const failures = outcome.scenarios.filter((x) => x.failures.length).map((s) => `${s.id}: ${s.failures.join('; ')}`); // prettier-ignore
      return { scores, hardFailed, costUsd: outcome.costUsd, failures, details: { ...outcome } };
    },
  };
}
