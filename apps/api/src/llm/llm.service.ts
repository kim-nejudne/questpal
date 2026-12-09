import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { costOf, MODELS, PRICES, type ModelId, type Usage } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AlertService } from '../alerts/alert.service.js';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { llmCalls, type LlmPurpose, type SpendCategory } from '../db/schema.js';
import { SpendService, type CapName } from '../spend/spend.service.js';
import { FakeLlm, loadScenarios } from './fake/fake-llm.js';
import { OutageService } from './outage.js';
import { z } from 'zod';

// The only caller of the Anthropic SDK (spec §7, §13.1). Every call: configured? → reserve the worst
// case → stream → settle from `usage` → one `llm_calls` row.

export const LLM_CONFIG = Symbol('LLM_CONFIG');
export interface LlmConfig {
  mode: 'fake' | 'live';
  /** One key per category; a missing key leaves that category "not configured" in live mode. */
  keys: Partial<Record<SpendCategory, string>>;
}

/** Narration ≤400 tokens plus tool calls (§7.3). */
export const MAX_TOKENS = 600;
// Retried here, not by the SDK: its retries also follow timeouts and dropped connections, after an
// attempt that may have been billed, and one reservation covers one attempt.
const RETRIES = 2;
const RETRY_BASE_MS = 500;
const EPHEMERAL = { type: 'ephemeral' } as const; // 5-minute TTL (§7.9)

// SPEC-QUESTION: DECISIONS 39, 118. Thinking tokens count against MAX_TOKENS, so every call runs at
// low effort. Sonnet thinks adaptively: with `between_tools` it can't think before replying and
// writes its plan as visible text (B20). Haiku turns thinking off; Opus 5.5 cannot.
const THINKING: Record<
  ModelId,
  Pick<Anthropic.MessageStreamParams, 'thinking' | 'output_config'>
> = {
  [MODELS.opus]: { output_config: { effort: 'low' } },
  [MODELS.sonnet]: { thinking: { type: 'adaptive' }, output_config: { effort: 'low' } },
  [MODELS.haiku]: { thinking: { type: 'disabled' }, output_config: { effort: 'low' } },
};

export interface LlmRequest {
  category: SpendCategory;
  purpose: LlmPurpose;
  /** A family DM call on Opus moves to Sonnet once family spend passes the Opus limit (§7.1). */
  model: ModelId;
  /** Cache order (§7.3): `cache` puts a breakpoint after that block. */
  system: { text: string; cache?: boolean }[];
  messages: Anthropic.MessageParam[];
  /** Index of the last message in the cached prefix (breakpoint 4, §7.3). */
  cacheThrough?: number;
  tools?: Anthropic.Tool[];
  toolChoice?: Anthropic.ToolChoice;
  /** B28: thinking off, so any words are visible text; a model that can't (Opus 5.5) ignores it. */
  noThinking?: boolean;
  /** Defaults to MAX_TOKENS (a DM turn); generation asks for more (§7.7). */
  maxTokens?: number;
  /** Structured output (`output_config.format`): Opus 5.5 refuses a forced tool (DECISIONS 68). */
  format?: Anthropic.JSONOutputFormat;
  promptHash?: string;
  /** Demo calls: the guest session's id (never its token), for the per-session cap. */
  sessionId?: string;
  turnId?: string;
  generationRunId?: string;
  evalRunId?: string;
  retrievedFactIds?: string[];
  /** Fake mode: `scenarios/<key>.json`; defaults to the purpose. */
  scenario?: string;
  /** Fake mode: values for `{{name}}` placeholders in the scenario's tool inputs. */
  fakeVars?: Record<string, string>;
  /** Streamed narration, as it arrives, before any output check: the caller decides who sees it. */
  onText?: (chunk: string) => void;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export type LlmResult =
  | {
      ok: true;
      /** The `llm_calls` row. */
      id: string;
      model: ModelId;
      /** The assistant message as returned, to send back in the next call of a tool loop. */
      content: Anthropic.ContentBlock[];
      text: string;
      toolCalls: ToolCall[];
      stopReason: Anthropic.StopReason | null;
      usage: Usage;
      costUsd: number;
    }
  | { ok: false; reason: 'not_configured' }
  | { ok: false; reason: 'capped'; cap: CapName }
  | { ok: false; reason: 'error'; id: string; error: string };

/** A tuple (`prefixItems`, `items: false`) becomes an array of its members: the API has no tuples. */
function untuple(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(untuple);
  if (typeof node !== 'object' || node === null) return node;
  const n = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, untuple(v)]));
  if (Array.isArray(n.prefixItems)) {
    n.items = { anyOf: n.prefixItems };
    delete n.prefixItems;
  }
  return n;
}

/**
 * A structured-output format for `LlmRequest.format`. The SDK moves the keywords the API's schema
 * subset lacks (lengths, bounds, exact counts) into descriptions; the caller re-checks with Zod.
 */
export function outputFormat(schema: z.ZodType): Anthropic.JSONOutputFormat {
  const json = untuple(z.toJSONSchema(schema, { reused: 'ref' })) as { type: 'object' };
  const { type, schema: wire } = jsonSchemaOutputFormat(json);
  return { type, schema: wire };
}

/** What a caller learns after the call: engine results, rejections, guardrail verdicts (§7.11). */
// Codes and ids only: player and model text never goes in here.
export interface LlmTrace {
  /** The call's tool calls with the engine's result for each (§7.11, DECISIONS 37). */
  toolCalls?: (ToolCall & { result: unknown })[];
  rejections?: { tool: string; code: string }[];
  guardrailVerdicts?: { stage: string; verdict: string; category?: string | null }[];
}

/** The API's own tool-use system prompt and message framing, which the request text doesn't show. */
const OVERHEAD_TOKENS = 1000;

/**
 * The most this request can cost: one token per 2 UTF-8 bytes (a multi-byte character is 3–4 bytes
 * and at most about one token) plus the overhead, every input
 * token at the cache-write price (the dearest), plus MAX_TOKENS of output.
 */
export function worstCaseUsd(params: Anthropic.MessageStreamParams, model: ModelId): number {
  const p = PRICES[model];
  // The output schema is part of the prompt the API builds. The 5.5 tokenizer is dense: count_tokens
  // measured 2.5 bytes a token for prompt prose and 2.2 for the example campaign's JSON (B19).
  const format = params.output_config?.format;
  const bytes = Buffer.byteLength(
    JSON.stringify([params.tools, params.system, params.messages, format]),
  );
  const input = Math.ceil(bytes / 2) + OVERHEAD_TOKENS;
  return (input * Math.max(p.input, p.cacheWrite5m) + params.max_tokens * p.output) / 1_000_000;
}

/** 429 and 5xx: the API refused before generating, so nothing was billed and a retry is safe. */
const unbilledRetryable = (err: unknown) =>
  err instanceof Anthropic.APIError &&
  err.status !== undefined &&
  (err.status === 429 || err.status >= 500);

function withBreakpoint(m: Anthropic.MessageParam): Anthropic.MessageParam {
  const blocks: Anthropic.ContentBlockParam[] =
    typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
  return {
    ...m,
    content: blocks.map((b, i) =>
      i === blocks.length - 1 ? ({ ...b, cache_control: EPHEMERAL } as typeof b) : b,
    ),
  } as Anthropic.MessageParam;
}

export function buildParams(req: LlmRequest, model: ModelId): Anthropic.MessageStreamParams {
  const breakpoints =
    req.system.filter((b) => b.cache).length + (req.cacheThrough === undefined ? 0 : 1);
  if (breakpoints > 4) throw new Error('At most 4 cache breakpoints');
  if (req.cacheThrough !== undefined && !req.messages[req.cacheThrough])
    throw new Error('cacheThrough is not a message index');
  return {
    model,
    max_tokens: req.maxTokens ?? MAX_TOKENS,
    system: req.system.map((b) => ({
      type: 'text' as const,
      text: b.text,
      ...(b.cache && { cache_control: EPHEMERAL }),
    })),
    messages: req.messages.map((m, i) => (i === req.cacheThrough ? withBreakpoint(m) : m)),
    ...(req.tools && { tools: req.tools }),
    ...(req.toolChoice && { tool_choice: req.toolChoice }),
    ...THINKING[model],
    ...(req.noThinking && THINKING[model].thinking && { thinking: { type: 'disabled' as const } }),
    ...(req.format && { output_config: { ...THINKING[model].output_config, format: req.format } }),
  };
}

interface Reply {
  content: Anthropic.ContentBlock[];
  stopReason: Anthropic.StopReason | null;
  usage: Usage;
  ttftMs: number | null;
}

@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private readonly clients = new Map<SpendCategory, Anthropic>();
  private readonly fake?: FakeLlm;

  constructor(
    @Inject(LLM_CONFIG) private readonly config: LlmConfig,
    @Inject(SpendService) private readonly spend: SpendService,
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) now: Clock,
    @Inject(AlertService) private readonly alerts: AlertService,
    @Inject(OutageService) private readonly outage: OutageService,
  ) {
    if (config.mode === 'fake') this.fake = new FakeLlm(loadScenarios(), now);
    else
      for (const [category, apiKey] of Object.entries(config.keys) as [SpendCategory, string][])
        if (apiKey)
          this.clients.set(category, new Anthropic({ apiKey, maxRetries: 0, logLevel: 'off' }));
    // Mode and category names only, so a production run on the fake is visible in the logs.
    this.logger.log(
      `LLM mode ${config.mode}; live categories: ${[...this.clients.keys()].join(', ') || 'none'}`,
    );
  }

  /** Fake mode serves every category; live mode only those with a key. */
  isConfigured(category: SpendCategory): boolean {
    return this.config.mode === 'fake' || this.clients.has(category);
  }

  async call(req: LlmRequest): Promise<LlmResult> {
    if (!this.isConfigured(req.category)) return { ok: false, reason: 'not_configured' };

    let model = req.model;
    let params = buildParams(req, model);
    const scenario = req.scenario ?? req.purpose;
    // A missing fake scenario throws before any reservation.
    this.fake?.scriptedCall(scenario, req.messages);
    const scope = { purpose: req.purpose, sessionId: req.sessionId };
    let reservation = await this.spend.reserve(req.category, worstCaseUsd(params, model), {
      ...scope,
      model,
    });
    if (!reservation.ok && reservation.cap === 'opus') {
      model = MODELS.sonnet;
      params = buildParams(req, model);
      reservation = await this.spend.reserve(req.category, worstCaseUsd(params, model), {
        ...scope,
        model,
      });
    }
    if (!reservation.ok) return { ok: false, reason: 'capped', cap: reservation.cap };

    const id = randomUUID();
    const row = {
      id,
      turnId: req.turnId,
      generationRunId: req.generationRunId,
      evalRunId: req.evalRunId,
      category: req.category,
      purpose: req.purpose,
      model,
      promptHash: req.promptHash,
      retrievedFactIds: req.retrievedFactIds,
    };
    const started = performance.now();
    let reply: Reply;
    for (let attempt = 0; ; attempt++) {
      try {
        reply = this.fake
          ? this.replay(this.fake.reply(scenario, params, req.fakeVars), req.onText, started)
          : await this.stream(req.category, params, req.onText, started);
        break;
      } catch (err) {
        if (attempt < RETRIES && unbilledRetryable(err)) {
          await this.sleep(RETRY_BASE_MS * 2 ** attempt);
          continue;
        }
        const error = errorCode(err);
        // An HTTP error status means the API answered without generating: nothing is billed. Anything
        // else (a timeout, a dropped connection, an error mid-stream, a throwing onText) may have run,
        // so the reservation stays until the sweeper settles it at its worst case.
        if (err instanceof Anthropic.APIError && err.status !== undefined)
          await this.quietly(id, 'release', () => this.spend.release(reservation.reservationId));
        await this.quietly(id, 'trace', () =>
          this.db
            .insert(llmCalls)
            .values({ ...row, totalMs: Math.round(performance.now() - started), error }),
        );
        this.logger.warn(`LLM call ${id} (${req.category}/${req.purpose}) failed: ${error}`);
        this.alerts.llmError(req.category, error);
        if (req.category === 'demo')
          await this.quietly(id, 'outage', () => this.outage.record(false));
        return { ok: false, reason: 'error', id, error };
      }
    }
    const totalMs = Math.round(performance.now() - started);

    const costUsd = costOf(reply.usage, model);
    const toolCalls = reply.content.flatMap((b) =>
      b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : [],
    );
    // A billed reply is returned even if its bookkeeping fails; an unsettled reservation is swept high.
    await this.quietly(id, 'trace', () =>
      this.db.insert(llmCalls).values({
        ...row,
        inputTokens: reply.usage.input_tokens,
        cacheWriteTokens: reply.usage.cache_creation_input_tokens ?? 0,
        cacheReadTokens: reply.usage.cache_read_input_tokens ?? 0,
        outputTokens: reply.usage.output_tokens,
        costUsd,
        ttftMs: reply.ttftMs,
        totalMs,
        stopReason: reply.stopReason,
        toolCalls: toolCalls.length ? toolCalls : null,
      }),
    );
    await this.quietly(id, 'settle', () =>
      this.spend.settle(reservation.reservationId, reply.usage, id),
    );
    if (req.category === 'demo') await this.outage.record(true);
    return {
      ok: true,
      id,
      model,
      content: reply.content,
      text: reply.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
      toolCalls,
      stopReason: reply.stopReason,
      usage: reply.usage,
      costUsd,
    };
  }

  /** Adds what the caller learned after the call (engine results, rejections, verdicts) to its row. */
  async annotate(id: string, trace: LlmTrace): Promise<void> {
    await this.db.update(llmCalls).set(trace).where(eq(llmCalls.id, id));
  }

  /** Overridden in tests so retries don't wait on real time. */
  private sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  private async quietly(id: string, step: string, run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (err) {
      // The error's name only: a driver message can quote the query.
      this.logger.error(
        `LLM call ${id}: ${step} failed (${err instanceof Error ? err.name : 'unknown'})`,
      );
    }
  }

  private replay(
    scripted: ReturnType<FakeLlm['reply']>,
    onText: LlmRequest['onText'],
    started: number,
  ): Reply {
    let ttftMs: number | null = null;
    for (const chunk of scripted.chunks) {
      ttftMs ??= Math.round(performance.now() - started);
      onText?.(chunk);
    }
    return {
      content: scripted.content,
      stopReason: scripted.stopReason,
      usage: scripted.usage,
      ttftMs,
    };
  }

  private async stream(
    category: SpendCategory,
    params: Anthropic.MessageStreamParams,
    onText: LlmRequest['onText'],
    started: number,
  ): Promise<Reply> {
    const stream = this.clients.get(category)!.messages.stream(params);
    let ttftMs: number | null = null;
    for await (const event of stream) {
      // Thinking deltas are neither shown nor counted: time to first token is the first visible text.
      if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') continue;
      ttftMs ??= Math.round(performance.now() - started);
      onText?.(event.delta.text);
    }
    const message = await stream.finalMessage();
    return {
      content: message.content,
      stopReason: message.stop_reason,
      usage: message.usage,
      ttftMs,
    };
  }
}

/** A code for `llm_calls.error` and logs: never the provider's message, which can quote the request. */
function errorCode(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (err instanceof Anthropic.APIConnectionError) return 'connection';
  if (err instanceof Anthropic.APIError) return err.status ? `api_${err.status}` : 'api_stream';
  return 'internal';
}
