import type Anthropic from '@anthropic-ai/sdk';
import type { Usage } from '@questpal/shared';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { Clock } from '../../clock.js';

// LLM_MODE=fake (spec §13.1): replays scripted narration and tool calls, and reports `usage` the way
// the API would bill this request, so caps, traces and the 🔧 panel behave as in production.

export const Scenario = z.strictObject({
  description: z.string(),
  calls: z
    .array(
      z.strictObject({
        /** Narration, streamed chunk by chunk. */
        text: z.array(z.string()).default([]),
        /** Instead of `text`: a structured-output reply, written inline… */
        json: z.unknown().optional(),
        /** …or a campaign from `packages/shared/fixtures/<name>.json` (generation, §7.7). */
        fixture: z
          .string()
          .regex(/^[\w-]+$/)
          .optional(),
        toolCalls: z
          .array(z.strictObject({ name: z.string(), input: z.record(z.string(), z.unknown()) }))
          .default([]),
        outputTokens: z.int().positive(),
      }),
    )
    .min(1),
});
export type Scenario = z.infer<typeof Scenario>;

const SCENARIO_DIR = new URL('./scenarios/', import.meta.url);
const require = createRequire(import.meta.url);
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(require.resolve(`@questpal/shared/fixtures/${name}.json`), 'utf8'));

/** Every `scenarios/<key>.json`, parsed. A malformed file throws at start-up, naming the file. */
export function loadScenarios(): Map<string, Scenario> {
  const scenarios = new Map<string, Scenario>();
  for (const file of readdirSync(SCENARIO_DIR).filter((f) => f.endsWith('.json'))) {
    const parsed = Scenario.safeParse(
      JSON.parse(readFileSync(new URL(file, SCENARIO_DIR), 'utf8')),
    );
    if (!parsed.success) throw new Error(`Fake LLM scenario ${file} is invalid`);
    for (const call of parsed.data.calls) {
      const json = call.fixture ? fixture(call.fixture) : call.json;
      if (json !== undefined) call.text = [JSON.stringify(json)];
    }
    scenarios.set(file.slice(0, -'.json'.length), parsed.data);
  }
  return scenarios;
}

const isToolResults = (m: Anthropic.MessageParam) =>
  Array.isArray(m.content) &&
  m.content.length > 0 &&
  m.content.every((b) => b.type === 'tool_result');

/** Which call of a scenario a request is: the assistant replies since the last real user message. */
export function scenarioStep(messages: Anthropic.MessageParam[]): number {
  let step = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'assistant') step++;
    else if (m.role === 'user' && !isToolResults(m)) break;
  }
  return step;
}

/** Replaces `{{name}}` in the input's strings; an unknown name is a fixture bug. */
function fill(input: unknown, key: string, vars: Record<string, string>): unknown {
  return JSON.parse(
    JSON.stringify(input).replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      if (!Object.hasOwn(vars, name))
        throw new Error(`Fake LLM scenario "${key}" needs {{${name}}}`);
      return vars[name]!;
    }),
  );
}

/**
 * Fake mode only: `fake:<key>=<scenario>` in the newest player message swaps that call's scenario,
 * so a browser playtest can seed a reply (an unsafe one for the output check, DECISIONS 56). The
 * key is named, so the input classifier reading the same words keeps its own scenario.
 */
function seeded(key: string, messages: Anthropic.MessageParam[], scenarios: Map<string, Scenario>) {
  const user = messages.findLast((m) => m.role === 'user' && !isToolResults(m));
  const text =
    typeof user?.content === 'string' ? user.content : JSON.stringify(user?.content ?? '');
  const name = new RegExp(`\\bfake:${key}=([\\w-]+)`).exec(text)?.[1];
  return name && scenarios.has(name) ? name : key;
}

const tokens = (text: string) => Math.ceil(text.length / 4);
const CACHE_TTL_MS = 5 * 60_000;
const hasCacheControl = (json: string): boolean => json.includes('"cache_control":');

export interface FakeReply {
  chunks: string[];
  content: Anthropic.ContentBlock[];
  stopReason: Anthropic.StopReason;
  usage: Usage;
}

export class FakeLlm {
  /** Simulated prompt cache: prefix hash → expiry (ms). */
  private readonly cache = new Map<string, number>();

  constructor(
    private readonly scenarios: Map<string, Scenario>,
    private readonly now: Clock,
  ) {}

  /** Throws on an unknown key or a step past the scenario's end: a test or fixture bug. */
  scriptedCall(key: string, messages: Anthropic.MessageParam[], at?: number) {
    key = seeded(key, messages, this.scenarios);
    const scenario = this.scenarios.get(key);
    if (!scenario) throw new Error(`No fake LLM scenario "${key}"`);
    const step = at ?? scenarioStep(messages);
    const call = scenario.calls[step];
    if (!call) throw new Error(`Fake LLM scenario "${key}" has no call ${step + 1}`);
    return { call, step };
  }

  /**
   * Call only after the reservation: it updates the simulated cache. A tool input string `{{name}}`
   * becomes `vars[name]`, for ids only known at run time (hero uuids).
   */
  reply(
    key: string,
    params: Anthropic.MessageStreamParams,
    vars: Record<string, string> = {},
    at?: number,
  ): FakeReply {
    const { call, step } = this.scriptedCall(key, params.messages, at);

    const content: Anthropic.ContentBlock[] = [];
    if (call.text.length) content.push({ type: 'text', text: call.text.join(''), citations: null });
    call.toolCalls.forEach((t, i) =>
      content.push({
        type: 'tool_use',
        id: `toolu_fake_${step}_${i}`,
        name: t.name,
        input: fill(t.input, key, vars),
        caller: { type: 'direct' },
      }),
    );
    return {
      chunks: call.text,
      content,
      stopReason: call.toolCalls.length ? 'tool_use' : 'end_turn',
      usage: { ...this.inputUsage(params), output_tokens: call.outputTokens },
    };
  }

  /**
   * Splits the request's input tokens as the API would: the longest prefix ending at a breakpoint that
   * was cached in the last 5 minutes is read, the rest up to the last breakpoint is written, and what
   * follows is plain input.
   * shortcut: ignores the API's minimum cacheable prefix (1–4K tokens), so tiny test prompts show
   * cache writes a real call wouldn't; model it if /lab hit rates from fake runs ever matter.
   */
  private inputUsage(params: Anthropic.MessageStreamParams): Omit<Usage, 'output_tokens'> {
    const segments = [
      ...(params.tools ?? []),
      ...(Array.isArray(params.system) ? params.system : params.system ? [params.system] : []),
      ...params.messages,
    ].map((s) => JSON.stringify(s));
    const now = this.now().getTime();
    const hash = createHash('sha256');
    let total = 0;
    let read = 0;
    let lastBreakpoint = 0;
    const prefixes: string[] = [];
    segments.forEach((s) => {
      hash.update(s);
      total += tokens(s);
      if (!hasCacheControl(s)) return;
      const key = hash.copy().digest('hex');
      prefixes.push(key);
      lastBreakpoint = total;
      if ((this.cache.get(key) ?? 0) > now) read = total;
    });
    for (const key of prefixes) this.cache.set(key, now + CACHE_TTL_MS);
    return {
      input_tokens: total - lastBreakpoint,
      cache_creation_input_tokens: lastBreakpoint - read,
      cache_read_input_tokens: read,
    };
  }
}
