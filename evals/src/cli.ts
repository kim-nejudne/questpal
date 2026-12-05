// `pnpm eval <suite> [--mode fake|live] [--model sonnet|opus|haiku] [--smoke]` (spec §11). Exit codes:
// 0 passed, 1 a hard gate failed, 2 bad usage or setup, 3 the testing ledger refused the run.
// Live mode reads ANTHROPIC_API_KEY_TESTING, EVAL_INGEST_URL and EVAL_INGEST_TOKEN; it belongs to
// .github/workflows/evals.yml (F43), never a build session. This package is not the API, so it reads
// its own env (DECISIONS 62).
import { loadPrompt } from '@questpal/prompts';
import { EVAL_METRICS, MODELS, type EvalRunIngest, type ModelId } from '@questpal/shared';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { CAPS } from '../../apps/api/src/spend/caps.js';
import { runSuite } from './run.js';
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
    log('Usage: pnpm eval <suite> [--mode fake|live] [--model sonnet|opus|haiku] [--smoke]');
    return 2;
  }
  const model = MODELS[modelName as keyof typeof MODELS] as ModelId;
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
  const estimate = mode === 'live' ? estimateUsd(suite.scenarios, model) : 0;
  log(`${name}: ${suite.scenarios.length} scenarios, ${mode}, ${model}, estimate $${estimate.toFixed(2)}`); // prettier-ignore

  let priorUsd = 0;
  const ingest = env.EVAL_INGEST_URL?.replace(/\/$/, '');
  const headers = { authorization: `Bearer ${env.EVAL_INGEST_TOKEN}`, 'content-type': 'application/json' }; // prettier-ignore
  if (mode === 'live') {
    if (!env.ANTHROPIC_API_KEY_TESTING || !ingest || !env.EVAL_INGEST_TOKEN) {
      log('Live mode needs ANTHROPIC_API_KEY_TESTING, EVAL_INGEST_URL and EVAL_INGEST_TOKEN.');
      return 2;
    }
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

  const outcome = await runSuite(suite, { mode, model, key: env.ANTHROPIC_API_KEY_TESTING, priorUsd }); // prettier-ignore
  const { scores, hardFailed } = scoreSuite(outcome.scenarios, outcome.replies);
  const promptHash = loadPrompt('dm-core').hash;
  const run: EvalRunIngest = {
    suite: name,
    model,
    promptHash,
    scores,
    costUsd: Math.round(outcome.costUsd * 1e8) / 1e8,
    gitSha: env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), // prettier-ignore
  };
  // Live runs are posted before anything else can fail: the money is spent, and the ledger must
  // count it. Fake runs never are: their scores mean nothing and they cost $0.
  let posted = true;
  if (mode === 'live') {
    const post = () => deps.fetch(`${ingest}/api/admin/eval-runs`, { method: 'POST', headers, body: JSON.stringify(run) }).catch(() => null); // prettier-ignore
    posted = (await post())?.ok || (await post())?.ok || false; // once more before giving up
  }
  const file = `${deps.outDir}/${name}.${modelName}.${promptHash.slice(0, 12)}.json`;
  mkdirSync(deps.outDir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...run, mode, estimateUsd: estimate, hardFailed, ...outcome }, null, 2) + '\n'); // prettier-ignore

  for (const [metric, s] of Object.entries(scores)) {
    const m = EVAL_METRICS[metric as keyof typeof EVAL_METRICS];
    log(`${s.ok ? 'pass' : 'FAIL'} ${m.gate.padEnd(4)} ${metric}: ${s.value.toFixed(2)} over ${s.n}`); // prettier-ignore
  }
  for (const s of outcome.scenarios.filter((x) => x.failures.length))
    log(`  ${s.id}: ${s.failures.join('; ')}`);
  log(`Cost $${run.costUsd.toFixed(4)}. Results: ${file}`);
  if (!posted) {
    log(`NOT IN THE LEDGER: posting failed twice. Post this run's $${run.costUsd.toFixed(4)} (the ingest fields of ${file}) before the next live run.`); // prettier-ignore
    return 2;
  }
  return hardFailed ? 1 : 0;
}
