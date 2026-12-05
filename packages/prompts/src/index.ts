// Versioned prompt files (spec §7.2, §7.14). Each `<name>.md` sits at the package root, so
// `../<name>.md` resolves the same from `src/` (dev, tests) and `dist/` (the API image).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export * from './schemas.js';

export const PROMPT_NAMES = [
  'dm-core',
  'classifier',
  'output-check',
  'summary',
  'recap',
  'memory-gen',
  'judge',
  'recap-judge',
  'generation-gate',
  'generation',
  'generation-repair',
  'generation-review',
  'generation-part',
] as const;
export type PromptName = (typeof PROMPT_NAMES)[number];

export interface Prompt {
  name: string;
  version: number;
  text: string;
  /** sha256 hex of name, version and `text`; logged as `llm_calls.prompt_hash`. */
  hash: string;
}

/** Parses `---\nname: …\nversion: N\n---\n<body>`. The body is trimmed and CRLF becomes LF. */
export function parsePrompt(raw: string): Prompt {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  if (!m) throw new Error('prompt has no front matter');
  const meta = Object.fromEntries(
    m[1]!.split(/\r?\n/).map((line) => {
      const i = line.indexOf(':');
      if (i < 1) throw new Error(`bad front matter line: ${line}`);
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
  );
  const version = Number(meta.version);
  if (!meta.name) throw new Error('prompt front matter has no name');
  if (!Number.isInteger(version) || version < 1)
    throw new Error(`prompt ${meta.name} has no valid version`);
  const text = m[2]!.replace(/\r\n/g, '\n').trim();
  const hash = createHash('sha256').update(`${meta.name}\n${version}\n${text}`).digest('hex');
  return { name: meta.name, version, text, hash };
}

const cache = new Map<PromptName, Prompt>();

export function loadPrompt(name: PromptName): Prompt {
  let prompt = cache.get(name);
  if (!prompt) {
    prompt = parsePrompt(readFileSync(new URL(`../${name}.md`, import.meta.url), 'utf8'));
    if (prompt.name !== name) throw new Error(`prompt file ${name}.md is named ${prompt.name}`);
    cache.set(name, prompt);
  }
  return prompt;
}

/** Rough token count (4 characters per token), for size budgets only; billing uses `usage`. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
