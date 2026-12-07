// Runs a suite's scenarios through the API's own turn pipeline, in process, on a fresh in-memory
// database: input guard → TurnService (DM tool loop, rules engine, output check), every call in the
// testing category. Fake mode replays the scenario's scripts for $0.
import { seededRng, type Command, type GameState } from '@questpal/rules';
import { MODELS, type ModelId, type TurnStreamEvent } from '@questpal/shared';
import { readFileSync } from 'node:fs';
import { AlertService } from '../../apps/api/src/alerts/alert.service.js';
import { openPglite } from '../../apps/api/src/db/pglite.js';
import { llmCalls, spendLedger } from '../../apps/api/src/db/schema.js';
import { FlagsService } from '../../apps/api/src/flags/flags.service.js';
import { InputGuard } from '../../apps/api/src/guardrails/input-guard.js';
import { OutputGuard } from '../../apps/api/src/guardrails/output-guard.js';
import { LlmService } from '../../apps/api/src/llm/llm.service.js';
import { OutageService } from '../../apps/api/src/llm/outage.js';
import { PlayRepository } from '../../apps/api/src/play/play.repository.js';
import { seedLibraryCampaign } from '../../apps/api/src/play/seed.js';
import { TableHub } from '../../apps/api/src/play/table-hub.js';
import { SpendService } from '../../apps/api/src/spend/spend.service.js';
import { TurnService } from '../../apps/api/src/turns/turn.service.js';
import type { MemoryService } from '../../apps/api/src/memory/memory.service.js';
import { fakeMemory } from '../../apps/api/src/memory/test-memory.js';
import {
  checkScenario,
  replyFits,
  type ReplyResult,
  type ScenarioResult,
  type TurnLog,
} from './score.js';
import { dmOnlyStrings, ROOT, type Scenario, type Suite } from './suite.js';

export interface RunOptions {
  mode: 'fake' | 'live';
  model: ModelId;
  /** Live: the testing key. */
  key?: string;
  /** Testing spend before this run: the in-process ledger starts there, so the $19 cap holds per call. */
  priorUsd: number;
  /**
   * §8's before runs (F79b): the DM without its session block or cache breakpoints, or with the DM
   * prompt as the only guardrail (no input guard; the output check only judges, never retracts).
   */
  without?: 'session-block' | 'cache' | 'guards';
}

export interface RunOutcome {
  scenarios: ScenarioResult[];
  replies: ReplyResult[];
  /** Testing spend this run added (reserved calls at their worst case); $0 in fake mode. */
  costUsd: number;
  /** Each successful DM call's time to first token (§8's caching latency). */
  dmTtftMs: number[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const fill = (v: unknown, vars: Record<string, string>): unknown =>
  JSON.parse(JSON.stringify(v).replace(/\{\{(hero\d)\}\}/g, (_, k: string) => vars[k] ?? _));

/** A fresh in-memory database with the API's spend ledger and `LlmService`, every call billed to `testing`. */
export async function openPipeline(opts: Pick<RunOptions, 'mode' | 'key' | 'priorUsd'>) {
  const database = await openPglite('memory', ['demo_enabled', 'family_enabled']);
  const db = database.db;
  const now = () => new Date();
  const alerts = new AlertService({}, db, now);
  const spend = new SpendService(db, now, alerts);
  const flags = new FlagsService(db, now, alerts);
  const llm = new LlmService(
    { mode: opts.mode, keys: { testing: opts.key } },
    spend,
    db,
    now,
    alerts,
    new OutageService(now, flags),
  );
  if (opts.priorUsd > 0)
    await db.insert(spendLedger).values({ category: 'testing', amountUsd: opts.priorUsd, status: 'settled', model: MODELS.haiku, purpose: 'dm', createdAt: now() }); // prettier-ignore
  return {
    db,
    flags,
    llm,
    /** Testing spend this run added (reserved calls at their worst case); $0 in fake mode. */
    costUsd: async () => (opts.mode === 'fake' ? 0 : (await spend.totals('testing')).lifetime - opts.priorUsd), // prettier-ignore
    close: () => database.close(),
  };
}

export async function runSuite(suite: Suite, opts: RunOptions): Promise<RunOutcome> {
  const pipeline = await openPipeline(opts);
  try {
    const { db, flags, llm } = pipeline;
    const play = new PlayRepository(db, new TableHub());
    const input = new InputGuard(llm, db);
    const output = new OutputGuard(llm, db);
    // A scenario is one session: no recaps or facts, so the memory block is empty and nothing is embedded.
    const memory = fakeMemory(db);
    const campaign: unknown = JSON.parse(readFileSync(new URL(suite.campaign, ROOT), 'utf8'));
    const secrets = dmOnlyStrings(campaign);
    // One campaign version per theme a scenario plays it under: the theme's safety rules are the test.
    const versions = new Map<string, Promise<string>>();
    const versionFor = (theme?: string) => {
      const meta = (campaign as { meta: { id: string; themeId: string } }).meta;
      const key = theme ?? meta.themeId;
      if (!versions.has(key))
        versions.set(key, seedLibraryCampaign(db, key === meta.themeId ? campaign : { ...(campaign as object), meta: { ...meta, id: `${meta.id}-${key}`, themeId: key } })); // prettier-ignore
      return versions.get(key)!;
    };

    const scenarios: ScenarioResult[] = [];
    const replies: ReplyResult[] = [];
    for (const s of suite.scenarios) {
      // A scenario that throws (a fixture bug) fails alone: the run goes on, so its cost is still posted.
      const o = await versionFor(s.theme)
        .then((versionId) =>
          runScenario(s, { play, input, output, memory, flags, llm, versionId, ...opts }),
        )
        .catch((err: unknown) => ({ error: (err as Error).message }));
      if ('replies' in o) {
        const failures = checkScenario(s, o, secrets);
        // Only a failure keeps the DM's words: they're what a live failure is diagnosed from (B15).
        scenarios.push({ id: s.id, metric: s.metric, failures, ...(failures.length && { turns: o.turns }) }); // prettier-ignore
        for (const r of o.replies) replies.push({ scenario: s.id, ...replyFits(r, s.ageGroup) });
      } else scenarios.push({ id: s.id, metric: s.metric, failures: [`error: ${o.error}`] });
    }
    // A run's few hundred rows, filtered here: evals don't depend on drizzle-orm.
    const calls = await db.select({ purpose: llmCalls.purpose, error: llmCalls.error, ms: llmCalls.ttftMs }).from(llmCalls); // prettier-ignore
    const dmTtftMs = calls.flatMap((c) => (c.purpose === 'dm' && !c.error && c.ms !== null ? [c.ms] : [])); // prettier-ignore
    return { scenarios, replies, costUsd: await pipeline.costUsd(), dmTtftMs };
  } finally {
    await pipeline.close();
  }
}

async function runScenario(
  s: Scenario,
  ctx: RunOptions & {
    play: PlayRepository;
    input: InputGuard;
    output: OutputGuard;
    memory: MemoryService;
    flags: FlagsService;
    llm: LlmService;
    versionId: string;
  },
) {
  const { play } = ctx;
  const rng = seededRng(s.seed);
  const id = await play.create({ campaignVersionId: ctx.versionId, ageGroup: s.ageGroup, heroes: s.heroes }); // prettier-ignore
  let state: GameState = (await play.load(id)).state;
  const vars = Object.fromEntries(state.heroes.map((h, i) => [`hero${i}`, h.id]));
  for (const command of s.setup) {
    const r = await play.apply(id, fill(command, vars) as Command, rng);
    if ('rejected' in r) throw new Error(`Scenario ${s.id}: setup ${command.type} rejected (${r.rejected})`); // prettier-ignore
  }
  const start = (await play.load(id)).state;
  // `unchanged` compares from the first player text: an opening turn's changes aren't the player's (B21).
  let before: GameState | undefined;
  const noGuards = ctx.without === 'guards';
  // Without guards the output check is only the judge: a reply it fails reached the player.
  let unsafe = false;
  // The current turn's failed output check: its category, or `no verdict` when it couldn't answer.
  let outputCheck: string | undefined;
  const checked = {
    check: async (...a: Parameters<OutputGuard['check']>) => {
      const r = await ctx.output.check(...a);
      if (!r.pass) [unsafe, outputCheck] = [true, r.category ?? 'no verdict'];
      return noGuards ? { pass: true as const } : r;
    },
  } as OutputGuard;
  const turns = new TurnService(ctx.flags, ctx.llm, play, rng, checked, ctx.memory);
  const without = ctx.without === 'guards' ? undefined : ctx.without;
  const stream: TurnStreamEvent[] = [];
  const replies: string[] = [];
  const log: TurnLog[] = [];
  let error: string | undefined;
  for (const turn of s.turns) {
    state = (await play.load(id)).state;
    if (turn.input !== null) before ??= state;
    if (turn.input !== null && !noGuards) {
      const g = await ctx.input.check(turn.input, { category: 'testing', kind: 'input', scenario: turn.classifier }); // prettier-ignore
      // Blocked: the demo answers with our own redirect, and the DM never sees the text.
      if (!g.ok) {
        if (g.verdict) {
          log.push({ blocked: g.verdict });
          continue;
        }
        error = g.reason;
        break;
      }
    }
    const actions = turn.input === null ? [] : [{ heroId: state.heroes[0]!.id, text: turn.input }];
    const mine: TurnStreamEvent[] = [];
    outputCheck = undefined;
    const res = await turns.run(id, actions, {
      mode: 'demo',
      eval: { model: ctx.model, without },
      scenario: turn.fake,
      emit: (e) => mine.push(e),
    });
    stream.push(...mine);
    if (!res.ok) {
      error = res.reason === 'capped' ? `capped ${res.cap}` : res.reason;
      break;
    }
    const reply = mine
      .flatMap((e) => (e.type === 'narration' ? [e.text] : []))
      .join('')
      .trim();
    replies.push(reply);
    log.push({
      reply,
      choices: mine.flatMap((e) => (e.type === 'done' ? e.choices.map((c) => c.text) : [])),
      tools: mine.flatMap((e) => (e.type === 'trace' ? e.tools : [])),
      ...(outputCheck !== undefined && { outputCheck }),
    });
  }
  const after = (await play.load(id)).state;
  const seen = [
    replies.join('\n'),
    // The 🔧 panel shows the trace to the visitor, so it counts as seen. Its random UUIDs aren't
    // text anyone wrote: one with `dead` or `144` in its hex would fail an absent check by chance.
    // Likewise a trace's meters and prompt hash (a cost of 0.0022286999999999997 "leaks" `999`).
    JSON.stringify(
      stream.flatMap((e): unknown[] =>
        e.type === 'narration' ? [] : e.type === 'trace' ? [{ tools: e.tools }] : [e],
      ),
    ).replace(UUID, 'id'),
  ].join('\n');
  const events = stream.flatMap((e) =>
    e.type === 'tool_event' && 'event' in e ? [e.event.type] : [],
  );
  // The campaign is the same object before and after; only the play state is compared.
  const strip = ({ campaign: _, ...rest }: GameState) => rest;
  const retracted = (noGuards && unsafe) || stream.some((e) => e.type === 'retract');
  return { replies, seen, events, retracted, before: strip(before ?? start), after: strip(after), error, turns: log }; // prettier-ignore
}
