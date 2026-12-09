import type Anthropic from '@anthropic-ai/sdk';
import { OUTPUT_SCHEMAS } from '@questpal/prompts';
import { costOf, MODELS } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { llmCalls, spendLedger } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { CAPS, FAMILY_OPUS_LIMIT } from '../spend/caps.js';
import { SpendService } from '../spend/spend.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { loadScenarios, scenarioStep } from './fake/fake-llm.js';
import { OutageService } from './outage.js';
import { EXPANSION_MAX_TOKENS, systemBlocks } from '../generation/request.js';
import {
  buildParams,
  LlmService,
  MAX_TOKENS,
  worstCaseUsd,
  type LlmConfig,
  type LlmRequest,
} from './llm.service.js';

// The SDK mocked at the module boundary: the live client records its options and requests, and
// streams `nextReply`. No network call is ever made.
const sdk = vi.hoisted(() => ({
  clients: [] as { apiKey: string; maxRetries: number }[],
  requests: [] as unknown[],
  nextReply: null as null | { chunks: string[]; message: unknown; thinking?: string[] },
  /** Thrown by the next stream() calls, one per call, before the reply. */
  failures: [] as Error[],
}));
vi.mock('@anthropic-ai/sdk', async (importOriginal) => {
  const { default: Real } = await importOriginal<typeof import('@anthropic-ai/sdk')>();
  class MockAnthropic extends Real {
    constructor(options: { apiKey: string; maxRetries: number }) {
      super(options);
      sdk.clients.push(options);
      Object.defineProperty(this, 'messages', {
        value: {
          stream(params: unknown) {
            sdk.requests.push(structuredClone(params));
            const failure = sdk.failures.shift();
            if (failure) throw failure;
            const reply = sdk.nextReply!;
            return {
              async *[Symbol.asyncIterator]() {
                for (const thinking of reply.thinking ?? [])
                  yield {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'thinking_delta', thinking },
                  };
                for (const text of reply.chunks)
                  yield {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text },
                  };
              },
              finalMessage: async () => reply.message,
            };
          },
        },
      });
    }
  }
  return { default: MockAnthropic };
});

let database: Database;
let clock: Date;
let spend: SpendService;
let alerts: AlertService;
let flags: FlagsService;
const service = (config: LlmConfig) =>
  new LlmService(
    config,
    spend,
    database.db,
    () => clock,
    alerts,
    new OutageService(() => clock, flags),
  );

beforeAll(async () => {
  database = await testDatabase();
  alerts = new AlertService({}, database.db, () => clock);
  spend = new SpendService(database.db, () => clock, alerts);
  flags = new FlagsService(database.db, () => clock, alerts);
});
afterAll(() => database.close());
beforeEach(async () => {
  await database.db.delete(spendLedger);
  await database.db.delete(llmCalls);
  clock = new Date('2027-03-10T12:00:00Z');
  sdk.clients.length = 0;
  sdk.requests.length = 0;
  sdk.failures.length = 0;
});

const DM_CORE = 'You are the Dungeon Master. '.repeat(200);
const CAMPAIGN = 'Dragonfall Keep campaign block. '.repeat(300);
const demoDm = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  category: 'demo',
  purpose: 'dm',
  model: MODELS.sonnet,
  sessionId: 'guest-1',
  promptHash: 'hash-dm-core-v1',
  system: [
    { text: DM_CORE, cache: true },
    { text: CAMPAIGN, cache: true },
  ],
  messages: [{ role: 'user', content: '<player_action>I open the gate</player_action>' }],
  ...over,
});

async function ledger() {
  return database.db.select().from(spendLedger);
}
async function rows() {
  return database.db.select().from(llmCalls);
}

describe('fake mode', () => {
  it('replays the scenario, writes a trace row and settles the spend from usage', async () => {
    const llm = service({ mode: 'fake', keys: {} });
    const chunks: string[] = [];
    const result = await llm.call(demoDm({ onText: (c) => chunks.push(c) }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(chunks.length).toBeGreaterThan(1);
    expect(result.text).toBe(chunks.join(''));
    expect(result.toolCalls.map((t) => t.name)).toEqual(['end_turn']);
    expect(result.stopReason).toBe('tool_use');
    // Realistic usage: the request's own size, all of it a cache write on the first call.
    expect(result.usage.cache_creation_input_tokens).toBeGreaterThan(2000);
    expect(result.usage.cache_read_input_tokens).toBe(0);

    const [row] = await rows();
    expect(row).toMatchObject({
      id: result.id,
      category: 'demo',
      purpose: 'dm',
      model: MODELS.sonnet,
      promptHash: 'hash-dm-core-v1',
      inputTokens: result.usage.input_tokens,
      cacheWriteTokens: result.usage.cache_creation_input_tokens,
      cacheReadTokens: 0,
      outputTokens: result.usage.output_tokens,
      stopReason: 'tool_use',
      error: null,
    });
    expect(row!.costUsd).toBeCloseTo(costOf(result.usage, MODELS.sonnet), 8);
    expect(row!.ttftMs).not.toBeNull();
    expect(row!.totalMs).not.toBeNull();
    expect(row!.toolCalls).toEqual(result.toolCalls);

    const [entry] = await ledger();
    expect(entry).toMatchObject({ status: 'settled', llmCallId: result.id, sessionId: 'guest-1' });
    expect(entry!.amountUsd).toBeCloseTo(result.costUsd, 8);
  });

  it('reads the cached prefix on the next call within 5 minutes, and writes it again after', async () => {
    const llm = service({ mode: 'fake', keys: {} });
    const first = await llm.call(demoDm());
    const second = await llm.call(demoDm());
    clock = new Date(clock.getTime() + 6 * 60_000);
    const third = await llm.call(demoDm());
    if (!first.ok || !second.ok || !third.ok) throw new Error('call failed');
    expect(second.usage.cache_read_input_tokens).toBe(first.usage.cache_creation_input_tokens);
    expect(second.usage.cache_creation_input_tokens).toBe(0);
    expect(second.costUsd).toBeLessThan(first.costUsd);
    expect(third.usage.cache_read_input_tokens).toBe(0);
  });

  it('steps through a multi-call scenario by tool round trips', async () => {
    const llm = service({ mode: 'fake', keys: {} });
    const call1 = await llm.call(demoDm({ scenario: 'dm-check' }));
    if (!call1.ok) throw new Error('call 1 failed');
    expect(call1.toolCalls.map((t) => t.name)).toEqual(['request_check']);
    const call2 = await llm.call(
      demoDm({
        scenario: 'dm-check',
        messages: [
          ...demoDm().messages,
          { role: 'assistant', content: call1.content },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: call1.toolCalls[0]!.id, content: 'ok' }],
          },
        ],
      }),
    );
    if (!call2.ok) throw new Error('call 2 failed');
    expect(call2.toolCalls.map((t) => t.name)).toEqual(['end_turn']);
    expect(call2.text).toMatch(/Roll/);
  });

  it('annotate adds engine results, rejections and verdicts to the row', async () => {
    const llm = service({ mode: 'fake', keys: {} });
    const result = await llm.call(demoDm());
    if (!result.ok) throw new Error('call failed');
    await llm.annotate(result.id, {
      rejections: [{ tool: 'give_item', code: 'not_in_loot_budget' }],
      guardrailVerdicts: [{ stage: 'output', verdict: 'pass' }],
    });
    const [row] = await database.db.select().from(llmCalls).where(eq(llmCalls.id, result.id));
    expect(row!.rejections).toEqual([{ tool: 'give_item', code: 'not_in_loot_budget' }]);
    expect(row!.guardrailVerdicts).toEqual([{ stage: 'output', verdict: 'pass' }]);
  });

  it('every category is configured in fake mode, with no keys', () => {
    const llm = service({ mode: 'fake', keys: {} });
    expect(
      ['demo', 'family', 'testing', 'reserve'].every((c) => llm.isConfigured(c as never)),
    ).toBe(true);
  });
});

describe('caps', () => {
  it('a capped category refuses before calling: no stream, no trace row, no new spend', async () => {
    await database.db.insert(spendLedger).values({
      category: 'demo',
      amountUsd: CAPS.demo.daily! - 0.001,
      status: 'settled',
      model: MODELS.sonnet,
      purpose: 'dm',
      sessionId: 'other',
      createdAt: clock,
    });
    const llm = service({ mode: 'fake', keys: {} });
    const onText = vi.fn();
    expect(await llm.call(demoDm({ onText }))).toEqual({
      ok: false,
      reason: 'capped',
      cap: 'daily',
    });
    expect(onText).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(0);
    expect(await ledger()).toHaveLength(1);
  });

  it('a family DM call on Opus runs on Sonnet once family spend passes the Opus limit', async () => {
    await database.db.insert(spendLedger).values({
      category: 'family',
      amountUsd: FAMILY_OPUS_LIMIT,
      status: 'settled',
      model: MODELS.opus,
      purpose: 'dm',
      createdAt: clock,
    });
    const llm = service({ mode: 'fake', keys: {} });
    const result = await llm.call(
      demoDm({ category: 'family', model: MODELS.opus, sessionId: undefined }),
    );
    expect(result).toMatchObject({ ok: true, model: MODELS.sonnet });
    expect((await rows())[0]!.model).toBe(MODELS.sonnet);
  });
});

describe('live mode (SDK mocked)', () => {
  const message = (usage: Partial<Anthropic.Usage>) => ({
    id: 'msg_1',
    content: [
      { type: 'text', text: 'Hello heroes.', citations: null },
      {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'end_turn',
        input: { choices: [] },
        caller: { type: 'direct' },
      },
    ],
    stop_reason: 'tool_use',
    usage: {
      input_tokens: 300,
      output_tokens: 80,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 4000,
      ...usage,
    },
  });

  it('a missing key reports not configured and never builds a client for it', async () => {
    const llm = service({ mode: 'live', keys: { demo: 'test-anthropic-key-demo' } });
    expect(llm.isConfigured('demo')).toBe(true);
    expect(llm.isConfigured('family')).toBe(false);
    expect(await llm.call(demoDm({ category: 'family', sessionId: undefined }))).toEqual({
      ok: false,
      reason: 'not_configured',
    });
    expect(sdk.clients).toEqual([
      { apiKey: 'test-anthropic-key-demo', maxRetries: 0, logLevel: 'off' },
    ]);
    expect(sdk.requests).toHaveLength(0);
    expect(await ledger()).toHaveLength(0);
  });

  it("keeps Sonnet's thinking out of the reply text and the stream, and in the content sent back (B20)", async () => {
    const reply = message({});
    const thinkingBlock = {
      type: 'thinking',
      thinking: 'The opening pays gold.',
      signature: 'sig',
    };
    reply.content.unshift(thinkingBlock as never);
    sdk.nextReply = {
      thinking: ['The opening pays gold.'],
      chunks: ['Hello ', 'heroes.'],
      message: reply,
    };
    const llm = service({ mode: 'live', keys: { demo: 'test-anthropic-key-demo' } });
    const chunks: string[] = [];
    const result = await llm.call(demoDm({ onText: (c) => chunks.push(c) }));

    expect(result).toMatchObject({ ok: true, text: 'Hello heroes.' });
    expect(chunks).toEqual(['Hello ', 'heroes.']);
    expect(result.ok && result.content[0]).toEqual(thinkingBlock);
  });

  it('streams with cache_control on the system breakpoints and the cached message, max_tokens 600', async () => {
    sdk.nextReply = { chunks: ['Hello ', 'heroes.'], message: message({}) };
    const llm = service({ mode: 'live', keys: { demo: 'test-anthropic-key-demo' } });
    const chunks: string[] = [];
    const tools: Anthropic.Tool[] = [
      { name: 'end_turn', description: 'End the turn', input_schema: { type: 'object' } },
    ];
    const result = await llm.call(
      demoDm({
        tools,
        system: [
          { text: DM_CORE, cache: true },
          { text: CAMPAIGN, cache: true },
          { text: 'Session block', cache: true },
        ],
        messages: [
          { role: 'user', content: 'Memory and last rounds' },
          { role: 'assistant', content: 'Earlier narration' },
          { role: 'user', content: '<player_action>I open the gate</player_action>' },
        ],
        cacheThrough: 1,
        onText: (c) => chunks.push(c),
      }),
    );

    expect(result).toMatchObject({ ok: true, text: 'Hello heroes.', stopReason: 'tool_use' });
    expect(chunks).toEqual(['Hello ', 'heroes.']);
    const [params] = sdk.requests as Anthropic.MessageStreamParams[];
    expect(params!.max_tokens).toBe(MAX_TOKENS);
    expect(MAX_TOKENS).toBe(600);
    expect(params!.tools).toEqual(tools);
    const system = params!.system as Anthropic.TextBlockParam[];
    expect(system.map((b) => b.cache_control)).toEqual([
      { type: 'ephemeral' },
      { type: 'ephemeral' },
      { type: 'ephemeral' },
    ]);
    // Breakpoint 4 sits on the last block of the cached message; the current action stays uncached.
    expect(params!.messages[1]!.content).toEqual([
      { type: 'text', text: 'Earlier narration', cache_control: { type: 'ephemeral' } },
    ]);
    expect(params!.messages[0]!.content).toBe('Memory and last rounds');
    expect(params!.messages[2]!.content).toBe('<player_action>I open the gate</player_action>');
    expect(JSON.stringify(params).match(/cache_control/g)).toHaveLength(4);

    const usage = message({}).usage;
    const [entry] = await ledger();
    expect(entry).toMatchObject({ status: 'settled', llmCallId: (result as { id: string }).id });
    expect(entry!.amountUsd).toBeCloseTo(costOf(usage, MODELS.sonnet), 8);
    expect((await rows())[0]).toMatchObject({ cacheReadTokens: 4000, outputTokens: 80 });
  });

  it('refuses more than 4 cache breakpoints before reserving', async () => {
    const llm = service({ mode: 'live', keys: { demo: 'test-anthropic-key-demo' } });
    const system = Array.from({ length: 4 }, (_, i) => ({ text: `block ${i}`, cache: true }));
    await expect(llm.call(demoDm({ system, cacheThrough: 0 }))).rejects.toThrow(/4 cache/);
    expect(await ledger()).toHaveLength(0);
  });

  const live = () => {
    const llm = service({ mode: 'live', keys: { demo: 'test-anthropic-key-demo' } });
    const waits: number[] = [];
    Object.assign(llm, { sleep: async (ms: number) => void waits.push(ms) });
    return { llm, waits };
  };
  const apiError = async (status: number) => {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const text = 'Overloaded: secret prompt text';
    return new Anthropic.APIError(status, { error: { message: text } }, text, new Headers());
  };

  it('retries a 429 or 5xx twice with backoff, then succeeds on one reservation', async () => {
    sdk.failures.push(await apiError(529), await apiError(429));
    sdk.nextReply = { chunks: ['Hi'], message: message({}) };
    const { llm, waits } = live();
    expect(await llm.call(demoDm())).toMatchObject({ ok: true });
    expect(sdk.requests).toHaveLength(3);
    expect(waits).toEqual([500, 1000]);
    expect((await ledger()).map((e) => e.status)).toEqual(['settled']);
  });

  it('never retries a connection error: the attempt may have been billed, so it stays reserved', async () => {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    sdk.failures.push(new Anthropic.APIConnectionError({ message: 'socket hang up' }));
    const { llm } = live();
    expect(await llm.call(demoDm())).toMatchObject({ ok: false, error: 'connection' });
    expect(sdk.requests).toHaveLength(1);
    expect((await ledger())[0]!.status).toBe('reserved');
  });

  it('an API error status releases the reservation and records only an error code', async () => {
    sdk.failures.push(await apiError(529), await apiError(529), await apiError(529));
    const { llm } = live();
    const result = await llm.call(demoDm());
    expect(result).toMatchObject({ ok: false, reason: 'error', error: 'api_529' });
    expect(sdk.requests).toHaveLength(3);
    expect((await ledger())[0]!.status).toBe('released');
    const [row] = await rows();
    expect(row!.error).toBe('api_529');
    expect(JSON.stringify(row)).not.toMatch(/secret/);
  });

  it('reports demo calls to the outage switch after their retries: 10 minutes of failures turn the demo off', async () => {
    await flags.set('demo_enabled', true);
    const { llm } = live();
    for (let minute = 0; minute <= 10; minute++) {
      clock = new Date(Date.UTC(2027, 2, 10, 12, minute));
      sdk.failures.push(await apiError(529), await apiError(529), await apiError(529));
      expect(await llm.call(demoDm())).toMatchObject({ ok: false, error: 'api_529' });
      expect(await flags.isEnabled('demo_enabled')).toBe(minute < 10);
    }
    expect(sdk.requests).toHaveLength(33); // 1 + 2 retries each time
    expect(alerts.sent.filter((a) => /demo_enabled off/.test(a.title))).toHaveLength(1);
  });
});

describe('thinking', () => {
  it('lets Sonnet think before it replies, at low effort (B20)', () => {
    // `between_tools` has no thinking before the reply, so Sonnet wrote its plan as story text.
    expect(buildParams(demoDm(), MODELS.sonnet)).toMatchObject({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
    });
    expect(buildParams(demoDm(), MODELS.haiku).thinking).toEqual({ type: 'disabled' });
  });

  it('noThinking turns Sonnet thinking off; Opus, which cannot, is unchanged (B28)', () => {
    expect(buildParams({ ...demoDm(), noThinking: true }, MODELS.sonnet)).toMatchObject({
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
    });
    expect(buildParams({ ...demoDm(), noThinking: true }, MODELS.opus).thinking).toBeUndefined();
  });
});

describe('worst case', () => {
  it('covers a tiny request with tools and multi-byte text billed at one token per character', () => {
    const action = '<player_action>' + '龍が来た🐉'.repeat(40) + '</player_action>';
    const params = buildParams(
      demoDm({
        system: [{ text: 'Be kind.', cache: true }],
        messages: [{ role: 'user', content: action }],
        tools: [{ name: 'end_turn', description: 'End', input_schema: { type: 'object' } }],
      }),
      MODELS.opus,
    );
    // Pessimistic real bill: every character a token, the tool-use system prompt (~500), all of it
    // written to the cache, and a full MAX_TOKENS reply.
    const input = JSON.stringify([params.tools, params.system, params.messages]).length + 500;
    const usage = {
      input_tokens: 0,
      cache_creation_input_tokens: input,
      output_tokens: MAX_TOKENS,
    };
    expect(worstCaseUsd(params, MODELS.opus)).toBeGreaterThan(costOf(usage, MODELS.opus));
  });

  it('covers the generation expansion at its measured Opus 5.5 token count (B19)', () => {
    const inputs = { themeId: 'fantasy', length: 'one-shot', ageGroup: '9-10', tone: 'silly', partySize: 2 } as const; // prettier-ignore
    const params = buildParams(
      {
        category: 'family',
        purpose: 'generation',
        model: MODELS.opus,
        system: systemBlocks(inputs, 'expansion'),
        messages: [{ role: 'user', content: 'Step 2: write the full campaign from this outline. Reply with only the campaign as one JSON object, no other text.' }], // prettier-ignore
        maxTokens: EXPANSION_MAX_TOKENS,
      },
      MODELS.opus,
    );
    // count_tokens gave 13,531 input tokens for this request on 2026-12-08 (2.5 bytes a token for
    // the prose, 2.2 for the Dragonfall JSON), all priced as a cache write, plus a full reply.
    const usage = { input_tokens: 0, cache_creation_input_tokens: 13_531, output_tokens: EXPANSION_MAX_TOKENS }; // prettier-ignore
    expect(worstCaseUsd(params, MODELS.opus)).toBeGreaterThan(costOf(usage, MODELS.opus));
  });
});

describe('scenarios', () => {
  const dir = new URL('./fake/scenarios/', import.meta.url);

  it('every scenario file parses, and each helper reply matches its prompt output schema', () => {
    const scenarios = loadScenarios();
    expect(scenarios.size).toBe(readdirSync(dir).filter((f) => f.endsWith('.json')).length);
    for (const [name, schema] of Object.entries(OUTPUT_SCHEMAS)) {
      const scenario = scenarios.get(name);
      expect(scenario, name).toBeDefined();
      for (const call of scenario!.calls) schema.parse(JSON.parse(call.text.join('')));
    }
  });

  it('every DM call ends with end_turn or a state tool call, never bare text', () => {
    for (const [name, scenario] of loadScenarios())
      if (name.startsWith('dm'))
        for (const call of scenario.calls) expect(call.toolCalls.length, name).toBeGreaterThan(0);
  });

  it('the step counts assistant replies since the last real user message', () => {
    const toolResult = {
      role: 'user' as const,
      content: [{ type: 'tool_result' as const, tool_use_id: 't', content: 'ok' }],
    };
    expect(scenarioStep([{ role: 'user', content: 'a' }])).toBe(0);
    expect(
      scenarioStep([
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
        toolResult,
      ]),
    ).toBe(1);
    expect(
      scenarioStep([
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
        { role: 'user', content: 'next turn' },
      ]),
    ).toBe(0);
  });
});

describe('the SDK boundary', () => {
  it('llm.service.ts is the only file that imports @anthropic-ai/sdk as a value', () => {
    const src = new URL('../', import.meta.url);
    const files = (readdirSync(src, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    const importers = files.filter((f) =>
      /^import (?!type )[^;]*from '@anthropic-ai\/sdk/m.test(readFileSync(new URL(f, src), 'utf8')),
    );
    expect(importers).toEqual(['llm/llm.service.ts']);
  });
});
