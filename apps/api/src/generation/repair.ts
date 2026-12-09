// Generation L4–L6 (spec §7.7), the pure parts: code fixes for numeric issues ($0), the problems an
// Opus repair is asked to fix, and the JSON Patch it answers with. DECISIONS 69.
import { loadPrompt, type GenerationPatch } from '@questpal/prompts';
import type { EncounterBalance } from '@questpal/rules';
import {
  ARCHETYPES,
  Campaign as CampaignSchema,
  validateCampaign,
  type Campaign,
  type CampaignIssue,
  type GenerationInputs,
} from '@questpal/shared';
import { z } from 'zod';
import { escapeTags } from '../dm/context.js';
import { gateText, settings } from './request.js';

/** Opus repair rounds (L6): the check after the last one is the third and final failure. */
export const REPAIR_ROUNDS = 2;
// SPEC-QUESTION: §7.7 gives no output cap for a repair (DECISIONS 69). Room for reading-level rewrites.
export const REPAIR_MAX_TOKENS = 8000;

/**
 * One thing the draft must fix. `detail` goes to the model only; the trace keeps `code`, `path` and
 * `note`, which holds code's own numbers only (never the model's words).
 */
export type Problem = { code: string; path: string; detail: string; note?: string };

export const traceOf = (p: Problem) => [p.code, p.path, p.note].filter(Boolean).join(' ');

/**
 * Numeric issues fixed in code: a monster stat into its band, chapter gold down to its budget, and an
 * archetype's stats, HP and defense back to the spec. What a fix can't settle (a monster whose bands
 * don't overlap) stays an issue and goes to the repair.
 */
export function codeFix(c: Campaign): { campaign: Campaign; fixes: string[] } {
  const next = structuredClone(c);
  const fixes: string[] = [];
  const set = (path: string, obj: Record<string, unknown>, key: string, to: unknown) => {
    if (JSON.stringify(obj[key]) === JSON.stringify(to)) return;
    fixes.push(typeof to === 'number' ? `${path} ${String(obj[key])}→${to}` : path);
    obj[key] = to;
  };
  for (const issue of validateCampaign(c)) {
    const parts = issue.path.split('.');
    const i = Number(parts[1]);
    if (issue.kind === 'monster-out-of-band') {
      const m = next.monsters[i]!;
      const field = parts[2] as 'hp' | 'defense' | 'hit' | 'damage';
      set(issue.path, m, field, Math.min(issue.max, Math.max(issue.min, m[field])));
    } else if (issue.kind === 'loot-over-budget' && issue.path.endsWith('.gold')) {
      set(issue.path, next.chapters[i]!.lootBudget, 'gold', issue.max);
    } else if (issue.kind === 'archetype-mismatch' && issue.field !== 'moves') {
      const a = next.archetypes[i]!;
      set(issue.path, a, issue.field, structuredClone(ARCHETYPES[a.archetype][issue.field]));
    }
  }
  return { campaign: next, fixes };
}

/** A size-cap repair aims this far under the cap, so a cut that is a little short still lands. */
const SIZE_TARGET = 0.9;

/**
 * Size-cap detail (B26): the cap's unit, how much to cut, and where the size is. The archetypes'
 * numbers and moves are fixed, so the cut must come from the other sections.
 */
function sizeDetail(c: Campaign, tokens: number, max: number): string {
  const target = Math.floor(max * SIZE_TARGET);
  const cut = tokens - target;
  const sections = Object.entries(c)
    .map(([k, v]) => [k, Math.ceil(JSON.stringify(v).length / 4)] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => (k === 'archetypes' ? `${k} ${n} (fixed stats, hp, defense and moves)` : `${k} ${n}`)); // prettier-ignore
  return `about ${tokens} tokens (the compact JSON's characters ÷ 4); the most is ${max}. Cut at least ${cut} tokens (about ${cut * 4} characters), to ${target}, ${Math.round((1 - SIZE_TARGET) * 100)}% under the most. Size by section: ${sections.join(', ')}`;
}

export function issueProblem(issue: CampaignIssue, c: Campaign): Problem {
  if (issue.kind === 'size-cap')
    return {
      code: issue.kind,
      path: issue.path,
      detail: sizeDetail(c, issue.tokens, issue.max),
      note: `${issue.tokens}/${issue.max}`,
    };
  const detail = ((): string => {
    switch (issue.kind) {
      case 'dangling-id':
        return `refers to id "${issue.id}", which does not exist`;
      case 'duplicate-id':
        return `id "${issue.id}" is used twice`;
      case 'disconnected-location':
        return `location "${issue.id}" cannot be reached from the first location`;
      case 'archetype-mismatch':
        return `the archetype's ${issue.field} differ from the archetype spec`;
      case 'monster-out-of-band':
        return `${issue.value} is outside ${issue.min}–${issue.max} for chapter ${issue.level}${issue.boss ? ' (boss)' : ''}`;
      case 'loot-over-budget':
        return `${issue.value} is over the budget of ${issue.max}`;
      case 'reading-level':
        return `public text reads at grade ${issue.grade}; the most is ${issue.max}`;
    }
  })();
  return { code: issue.kind, path: issue.path, detail };
}

/** Zod issues of a draft that is not yet a Campaign. Messages go to the model, never to the trace. */
export const schemaProblems = (e: {
  issues: { path: PropertyKey[]; message: string }[];
}): Problem[] =>
  e.issues
    .slice(0, 50)
    .map((i) => ({ code: 'schema', path: i.path.map(String).join('.'), detail: i.message }));

/** An encounter the auto-tune could not bring inside its win-rate target (structural, §7.7 L6). */
export const balanceProblem = (b: EncounterBalance, index: number): Problem => ({
  code: 'balance',
  path: `encounters.${index}`,
  detail: `the heroes win ${Math.round(b.winRate * 100)}% of ${b.fights} simulated fights; the target is ${Math.round(b.target.min * 100)}–${Math.round(b.target.max * 100)}%, and the monster numbers are already at the edge of their bands`,
});

/** A dotted issue path as the JSON Pointer the patch uses. */
function pointer(path: string): string {
  if (path === '') return '(the whole campaign)';
  if (path === 'public') return '(all public text)';
  return `/${path.replace(/:.*$/, '').split('.').join('/')}`;
}

/** A part's key (`chapters.1`) as the JSON Pointer a patch uses (`/chapters/1`). */
export const partPointer = (part: string) => `/${part.split('.').join('/')}`;

/**
 * A part regeneration's patch stays inside its part (H6): an operation below the part, or replacing
 * it whole. Adding or removing the part itself would shift every later index in its list.
 */
export function inPart(o: GenerationPatch['ops'][number], part: string): boolean {
  const p = partPointer(part);
  return o.path.startsWith(`${p}/`) || (o.path === p && o.op === 'replace');
}

/** A part regeneration's scoped L3 message (H6): the campaign as data, then the part to rewrite. */
export function partMessage(i: GenerationInputs, campaign: Campaign, part: string): string {
  return [
    gateText(i),
    settings(i),
    `<campaign>\n${escapeTags(JSON.stringify(campaign))}\n</campaign>`,
    `<part>${partPointer(part)}</part>`,
    loadPrompt('generation-part').text,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** L6's user message, after the cached prefix (format spec + archetypes, theme, Dragonfall). */
export function repairMessage(i: GenerationInputs, draft: unknown, problems: Problem[]): string {
  const list = problems.map((p) => `- ${pointer(p.path)}: ${p.code}: ${p.detail}`).join('\n');
  return [
    gateText(i),
    settings(i),
    `<draft>\n${escapeTags(JSON.stringify(draft))}\n</draft>`,
    `<problems>\n${escapeTags(list)}\n</problems>`,
    loadPrompt('generation-repair').text,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// Every property name in the Campaign schema: the only path keys a trace may keep.
const SCHEMA_KEYS = new Set<string>();
(function collect(node: unknown): void {
  if (Array.isArray(node)) return node.forEach(collect);
  if (typeof node !== 'object' || node === null) return;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties' && typeof v === 'object' && v !== null)
      Object.keys(v).forEach((key) => SCHEMA_KEYS.add(key));
    collect(v);
  }
})(z.toJSONSchema(CampaignSchema, { unrepresentable: 'any' }));

/**
 * A patch operation for the trace: its path is model text, so any part that is not a list index,
 * `-` or a Campaign field name is masked (`add /npcs/0/*`).
 */
export function traceOp(o: GenerationPatch['ops'][number]): string {
  const parts = o.path
    .split('/')
    .slice(1)
    .map((k) => (INDEX.test(k) || k === '-' || SCHEMA_KEYS.has(k) ? k : '*'));
  return `${o.op} /${parts.join('/')}`;
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const INDEX = /^(0|[1-9]\d*)$/;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Applies a JSON Patch (RFC 6902 add, remove, replace) to a copy of `doc`, all or nothing.
 * `error` names the failing operation by index and why in code's words (`patch:3 not-json`, B27): the
 * patch is model text. `detail` says why, for the next repair round only (B25): it quotes the path.
 */
export function applyPatch(
  doc: unknown,
  ops: GenerationPatch['ops'],
): { ok: true; doc: unknown } | { ok: false; error: string; detail: string } {
  const out = structuredClone(doc);
  for (const [n, o] of ops.entries()) {
    const failWith = (category: string, why: string) => ({
      ok: false as const,
      error: `patch:${n} ${category}`,
      detail: `operation ${n} (${o.op} ${o.path}): ${why}`,
    });
    const fail = failWith('no-path', 'its path does not exist in the draft');
    const keys = o.path
      .split('/')
      .slice(1)
      .map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (keys.some((k) => FORBIDDEN.has(k)))
      return failWith('forbidden-key', 'its path uses a key that is not allowed');
    let value: unknown = o.text;
    if (o.op !== 'remove') {
      if (o.text !== undefined && o.json !== undefined)
        return failWith('two-values', 'it has both text and json: give one');
      if (o.text === undefined && o.json === undefined)
        return failWith('no-value', 'it has no value: give text for a string, json for anything else'); // prettier-ignore
      if (o.json !== undefined)
        try {
          value = JSON.parse(o.json);
        } catch {
          return failWith('not-json', 'its json is not JSON text: put a string in text instead');
        }
    }
    const last = keys.pop()!;
    let parent: unknown = out;
    for (const k of keys) {
      if (Array.isArray(parent) && INDEX.test(k)) parent = parent[Number(k)];
      else if (isRecord(parent) && Object.hasOwn(parent, k)) parent = parent[k];
      else return fail;
    }
    if (Array.isArray(parent)) {
      const i = o.op === 'add' && last === '-' ? parent.length : INDEX.test(last) ? +last : -1;
      if (i < 0 || i > parent.length || (o.op !== 'add' && i === parent.length)) return fail;
      if (o.op === 'add') parent.splice(i, 0, value);
      else if (o.op === 'remove') parent.splice(i, 1);
      else parent[i] = value;
    } else if (isRecord(parent)) {
      if (o.op !== 'add' && !Object.hasOwn(parent, last)) return fail;
      if (o.op === 'remove') delete parent[last];
      else parent[last] = value;
    } else return fail;
  }
  return { ok: true, doc: out };
}
