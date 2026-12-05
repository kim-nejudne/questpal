// The memory/RAG suite (spec §11.1, §8; F71). Synthetic 5-, 30- and 100-session memories with 20
// questions each, whose answer is one known fact. Every question goes through the API's own
// `MemoryService.forTurn` as a turn's query; recall@8 is the share whose answer fact reaches the memory
// block. Fake mode embeds with the deterministic hash embedding ($0, CI); live mode with Voyage.
// The memories are made once by `pnpm eval memory-gen` (live: Haiku, a dispatch job; fake: a seeded
// template) and committed under evals/memory/.
import { estimateTokens, loadPrompt, MemoryGenOutput } from '@questpal/prompts';
import { seededRng, type MemoryKind, type Rng } from '@questpal/rules';
import { MODELS, scoreMetric, type EvalScore } from '@questpal/shared';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { openPglite } from '../../apps/api/src/db/pglite.js';
import { memoryFacts, sessionRecaps } from '../../apps/api/src/db/schema.js';
import type { LlmService } from '../../apps/api/src/llm/llm.service.js';
import { EmbeddingService } from '../../apps/api/src/memory/embedding.service.js';
import { factLine, MemoryService, recapLine } from '../../apps/api/src/memory/memory.service.js'; // prettier-ignore
import { PlayRepository } from '../../apps/api/src/play/play.repository.js';
import { seedTestOneShot } from '../../apps/api/src/play/seed.js';
import { TableHub } from '../../apps/api/src/play/table-hub.js';
import { PINNED } from '../../apps/api/src/tables/session-recap.js';

/** §11.1: three memories, 60 questions. */
export const MEMORY_SIZES = [5, 30, 100] as const;
export const QUESTIONS_PER_MEMORY = 20;
/** §11.2's rag-recall row is measured at these sizes; 5 sessions always fit whole (all memory). */
const GATED_SIZES = [30, 100];

type Session = z.infer<typeof MemoryGenOutput>['sessions'][number];
type Question = z.infer<typeof MemoryGenOutput>['questions'][number];

/** Why a question can't be scored: its answer must be a non-pinned fact (pinned ones are always in). */
function questionProblem(sessions: Session[], q: Question, first = 1): string | null {
  const fact = sessions[q.session - first]?.facts[q.fact];
  if (!fact) return `no fact ${q.fact} in session ${q.session}`;
  return PINNED.includes(fact.kind) ? `session ${q.session} fact ${q.fact} is pinned` : null;
}

export const MemoryFixture = MemoryGenOutput.extend({
  description: z.string(),
  /** `template`: the seeded stand-in; `haiku`: the dispatch job's output. */
  source: z.enum(['template', 'haiku']),
}).superRefine((m, ctx) => {
  for (const q of m.questions) {
    const problem = questionProblem(m.sessions, q);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  }
});
export type MemoryFixture = z.infer<typeof MemoryFixture>;

export const memoryFile = (sessions: number) =>
  new URL(`../memory/sessions-${sessions}.json`, import.meta.url);
export function loadMemory(file: URL | string): MemoryFixture {
  const parsed = MemoryFixture.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) throw new Error(`${String(file)} is invalid: ${z.prettifyError(parsed.error)}`); // prettier-ignore
  return parsed.data;
}
export const loadMemories = () =>
  MEMORY_SIZES.map((n) => {
    const fixture = loadMemory(memoryFile(n));
    if (fixture.sessions.length !== n) throw new Error(`sessions-${n}.json has ${fixture.sessions.length} sessions`); // prettier-ignore
    return fixture;
  });

/** Keys a memory run by what it measures: the RAG code and the fixtures (§7.14's prompt hash). */
export function memoryHash(fixtures: MemoryFixture[]): string {
  const h = createHash('sha256');
  for (const f of ['memory.service.ts', 'embedding.service.ts'])
    h.update(readFileSync(new URL(`../../apps/api/src/memory/${f}`, import.meta.url)));
  return h.update(JSON.stringify(fixtures)).digest('hex');
}

export type MemoryResult = {
  sessions: number;
  facts: number;
  questions: number;
  hits: number;
  recall: number;
  /** The whole memory (recap logs and facts), as the block would hold it without RAG. */
  allTokens: number;
  /** The block's mean size over the questions. */
  blockTokens: number;
  mode: 'all' | 'top';
  /** Indexes of the questions whose answer missed the block. */
  missed: number[];
};

/** Small calls stay well inside `EmbeddingService`'s 3 s timeout (Voyage takes up to 1,000 texts). */
const EMBED_CHUNK = 32;

/**
 * Loads each memory into a fresh in-memory database as `SessionRecaps` stores it (facts embedded at
 * write time) and asks every question through `MemoryService.forTurn`. `failedEmbeds` counts calls
 * that returned no vectors: those questions fell back to full-text, so the run is inconclusive.
 */
// SPEC-QUESTION: DECISIONS 91 (fake mode's "fixture embeddings" are the hash embedding of the text).
export async function runMemory(fixtures: MemoryFixture[], embeddings: EmbeddingService) {
  const database = await openPglite('memory', []);
  let failedEmbeds = 0;
  const counted = {
    embed: async (texts: string[], type: 'document' | 'query') => {
      const v = await embeddings.embed(texts, type);
      if (!v) failedEmbeds++;
      return v;
    },
  } as EmbeddingService;
  try {
    const db = database.db;
    const play = new PlayRepository(db, new TableHub());
    const versionId = await seedTestOneShot(db);
    const memory = new MemoryService(db, counted);
    const results: MemoryResult[] = [];
    for (const m of fixtures) {
      const playthroughId = await play.create({ campaignVersionId: versionId, ageGroup: '9-10', heroes: [{ name: 'Wren', archetype: 'protector' }] }); // prettier-ignore
      await db.insert(sessionRecaps).values(m.sessions.map((s, i) => ({ playthroughId, sessionNo: i + 1, kidRecap: null, parentLog: s.parentLog }))); // prettier-ignore
      const facts = m.sessions.flatMap((s, i) =>
        s.facts.map((f) => ({ id: randomUUID(), sessionNo: i + 1, ...f })),
      );
      const vectors: (number[] | null)[] = [];
      for (let i = 0; i < facts.length; i += EMBED_CHUNK) {
        const chunk = facts.slice(i, i + EMBED_CHUNK);
        vectors.push(...((await counted.embed(chunk.map((f) => f.text), 'document')) ?? chunk.map(() => null))); // prettier-ignore
      }
      // Recaps then facts in session order, so `createdAt` ties keep the fixture's order.
      await db.insert(memoryFacts).values(facts.map((f, i) => ({ id: f.id, playthroughId, kind: f.kind, text: f.text, entityIds: [], sessionNo: f.sessionNo, pinned: PINNED.includes(f.kind), embedding: vectors[i] }))); // prettier-ignore
      const idOf = (q: Question) => facts.filter((f) => f.sessionNo === q.session)[q.fact]!.id;

      const allTokens = estimateTokens(
        [
          ...m.sessions.map((s, i) => recapLine({ sessionNo: i + 1, parentLog: s.parentLog })),
          ...facts.map(factLine),
        ].join('\n'),
      );
      let hits = 0;
      let blockTokens = 0;
      let mode: MemoryResult['mode'] = 'all';
      const missed: number[] = [];
      for (const [i, q] of m.questions.entries()) {
        const block = await memory.forTurn(playthroughId, q.question);
        if (block.factIds.includes(idOf(q))) hits++;
        else missed.push(i);
        blockTokens += block.mode.tokens;
        mode = block.mode.mode;
      }
      const n = m.questions.length;
      results.push({ sessions: m.sessions.length, facts: facts.length, questions: n, hits, recall: n ? hits / n : 1, allTokens, blockTokens: Math.round(blockTokens / (n || 1)), mode, missed }); // prettier-ignore
    }
    return { results, failedEmbeds };
  } finally {
    await database.close();
  }
}

/** §11.2: recall@8 at 30 and 100 sessions must both reach 90%, so the score is the lower one. */
// SPEC-QUESTION: DECISIONS 91 (one rag-recall score per run: the lower of the two sizes).
export function memoryScores(results: MemoryResult[]): { 'rag-recall': EvalScore } {
  const gated = results.filter((r) => GATED_SIZES.includes(r.sessions));
  const value = gated.length ? Math.min(...gated.map((r) => r.recall)) : 1;
  return { 'rag-recall': scoreMetric('rag-recall', value, gated.reduce((n, r) => n + r.questions, 0)) }; // prettier-ignore
}

// ——— Making the memories ———

/** Sessions per Haiku call, and what one call may write. */
export const GEN_BATCH = 5;
export const GEN_MAX_TOKENS = 4000;
/** Reserved per call against the ledger (27 calls, $0.81); §11.4 expects about $0.50 spent. */
export const GEN_CALL_USD = 0.03;
// shortcut: only the newest facts go back to Haiku, so a 100-session world may repeat an early one;
// raise it if the dispatch output shows repeats (the run validates questions, not repeats).
const PRIOR_FACTS = 150;

export const genCalls = (sessions: number) => Math.ceil(sessions / GEN_BATCH);
/** Questions spread evenly over a memory's batches (or its sessions). */
const share = (total: number, parts: number, i: number) =>
  Math.floor(((i + 1) * total) / parts) - Math.floor((i * total) / parts);

/** One batch's user message: the memory's size, the sessions to write, and the facts so far. */
export function genRequest(
  sessions: number,
  first: number,
  count: number,
  questions: number,
  prior: string[],
) {
  // prettier-ignore
  return [
    `This memory has ${sessions} sessions. Write sessions ${first} to ${first + count - 1} (${count} sessions).`,
    `Write ${questions} questions about these sessions' facts.`,
    '',
    prior.length ? 'Facts so far, oldest first:' : 'No facts yet: this is the first session.',
    ...prior.slice(-PRIOR_FACTS).map((f) => `- ${f}`),
  ].join('\n');
}

/** A batch reply, checked: the sessions it was asked for and exactly `questions` valid questions. */
export function parseGenBatch(text: string, first: number, count: number, questions: number) {
  // prettier-ignore
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = MemoryGenOutput.safeParse(raw);
  if (!parsed.success || parsed.data.sessions.length !== count) return null;
  const valid = parsed.data.questions.filter((q) => !questionProblem(parsed.data.sessions, q, first)); // prettier-ignore
  return valid.length >= questions ? { sessions: parsed.data.sessions, questions: valid.slice(0, questions) } : null; // prettier-ignore
}

/** Haiku writes one memory, a batch at a time (testing category). Null when a batch fails twice. */
export async function generateMemory(
  llm: LlmService,
  sessions: number,
  questions = QUESTIONS_PER_MEMORY,
): Promise<MemoryFixture | null> {
  // prettier-ignore
  const prompt = loadPrompt('memory-gen');
  const out: MemoryFixture = { description: `${sessions} synthetic sessions written by Haiku (pnpm eval memory-gen --mode live).`, source: 'haiku', sessions: [], questions: [] }; // prettier-ignore
  const batches = genCalls(sessions);
  for (let b = 0; b < batches; b++) {
    const first = b * GEN_BATCH + 1;
    const count = Math.min(GEN_BATCH, sessions - b * GEN_BATCH);
    const want = share(questions, batches, b);
    const prior = out.sessions.flatMap((s) => s.facts.map((f) => f.text));
    let batch = null;
    for (let attempt = 0; attempt < 2 && !batch; attempt++) {
      const r = await llm.call({
        category: 'testing',
        // The synthetic recaps stand in for the session-end recap call.
        purpose: 'recap',
        scenario: 'memory-gen',
        model: MODELS.haiku,
        system: [{ text: prompt.text }],
        messages: [{ role: 'user', content: genRequest(sessions, first, count, want, prior) }],
        promptHash: prompt.hash,
        maxTokens: GEN_MAX_TOKENS,
      });
      if (!r.ok) return null;
      batch = parseGenBatch(r.text, first, count, want);
    }
    if (!batch) return null;
    out.sessions.push(...batch.sessions);
    out.questions.push(...batch.questions);
  }
  return out;
}

// SPEC-QUESTION: DECISIONS 91 (no Haiku in a build session: the committed memories are this stand-in
// until the dispatch job's output replaces them).
// The seeded stand-in: a recurring cast in a fixed world, each fact unique by (template, subject) so
// every question has exactly one answer. The questions name their subject but say the rest in other
// words where the template allows, as the Haiku prompt asks.
const FIRST = ['Pip', 'Bram', 'Tilly', 'Mossy', 'Fenn', 'Clover', 'Wick', 'Hazel', 'Rook', 'Nettle', 'Puddle', 'Sorrel', 'Thistle', 'Marlo', 'Dot', 'Ember', 'Quill', 'Bobbin', 'Sage', 'Tansy']; // prettier-ignore
const LAST = ['Copperkettle', 'Underbough', 'Fernwhistle', 'Mudlark', 'Honeyrind', 'Stillwater', 'Pebbletoe', 'Gladhand']; // prettier-ignore
const ROLES = ['otter ferry keeper', 'badger blacksmith', 'hedgehog baker', 'owl librarian', 'mole miner', 'fox tailor', 'heron lighthouse keeper', 'rabbit gardener', 'squirrel postmaster', 'toad innkeeper']; // prettier-ignore
const PLACES = ['Bramble Cave', 'the Whistling Mill', 'Mossy Ford', 'Lantern Hill', 'the Sunken Library', 'Oakhollow market', 'the Glass Marsh', 'Cobweb Tower', 'Puddlebrook bridge', 'the Snoring Woods', 'Kettle Falls', 'the Old Quarry', 'Starfall Meadow', 'the Clockwork Barn', 'Gooseberry Island']; // prettier-ignore
const ITEMS = ['a silver acorn', 'a humming teapot', 'a map drawn on a leaf', 'a feather quill that writes by itself', 'a jar of captured moonlight', 'a brass compass that points to lost things', 'a pair of squeaky boots', 'a never-empty biscuit tin', 'a tiny bell made of ice', 'a glowing pebble', 'a kite that flies without wind', 'a spoon that sings lullabies']; // prettier-ignore
const POWERS = ['glows when danger is near', 'makes the holder float a little', 'opens any wooden door', 'warms cold hands', 'whispers the way home', 'turns rain into soap bubbles', 'lets the holder talk to frogs', 'shrinks to fit in a pocket']; // prettier-ignore
const FEARS = [['thunder', 'under the dock'], ['spiders', 'in the attic'], ['the dark', 'behind the bakery ovens'], ['loud bells', 'in a hollow log'], ['geese', 'up the nearest tree'], ['deep water', 'on the highest shelf']]; // prettier-ignore
const HOBBIES = [['blue buttons', 'a biscuit tin'], ['old keys', 'a velvet bag'], ['seashells', 'the bathtub'], ['pressed flowers', 'a heavy book'], ['bottle caps', 'a boot'], ['lost socks', 'the chimney']]; // prettier-ignore
const FOODS = ['blackberry tarts', 'cheese scones', 'honey buns', 'carrot cake', 'acorn bread', 'plum pies']; // prettier-ignore
const PETS = ['a runaway goat', 'a stuck kitten', 'a lost duckling', 'a grumpy tortoise', 'a homesick snail']; // prettier-ignore
const TASKS = ['find the missing bridge plank', 'return a borrowed umbrella', 'bring back a lost lantern', 'deliver a letter to the lighthouse', 'fix the broken windmill sail', 'find out who keeps ringing the bell at night']; // prettier-ignore
const CREATURES = ['a sulky troll', 'three pie goblins', 'a sleepy dragon', 'a gang of mischievous crows', 'a bossy scarecrow', 'a hungry swamp eel']; // prettier-ignore

type Cast = { name: string; role: string };
type Templ = { kind: MemoryKind; subject: 'npc' | 'place'; fact: (s: string, r: Rng, c: Cast[]) => string; q?: (s: string) => string }; // prettier-ignore
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[r(xs.length) - 1]!;
const TEMPLATES: Templ[] = [
  { kind: 'npc_fact', subject: 'npc', fact: (n, r) => { const [f, w] = pick(r, FEARS); return `${n} is scared of ${f} and hides ${w} whenever it comes.`; }, q: (n) => `What frightens ${n}, and where do they go?` }, // prettier-ignore
  { kind: 'npc_fact', subject: 'npc', fact: (n, r) => { const [h, w] = pick(r, HOBBIES); return `${n} collects ${h} and keeps them in ${w}.`; }, q: (n) => `What does ${n} like to gather and store?` }, // prettier-ignore
  { kind: 'npc_fact', subject: 'npc', fact: (n, r) => `${n} owes the heroes a favour for rescuing ${pick(r, PETS)} near ${pick(r, PLACES)}.`, q: (n) => `Why is ${n} in the heroes' debt?` }, // prettier-ignore
  { kind: 'npc_fact', subject: 'npc', fact: (n, r) => `${n} knows the secret password to ${pick(r, PLACES)}: "${pick(r, FOODS)} at midnight".`, q: (n) => `Which secret word did ${n} share with the party?` }, // prettier-ignore
  { kind: 'npc_fact', subject: 'npc', fact: (n, r, c) => `${n} is the older cousin of ${pick(r, c.filter((x) => x.name !== n)).name} and visits every market day.`, q: (n) => `Who in the family is ${n} related to?` }, // prettier-ignore
  { kind: 'npc_fact', subject: 'npc', fact: (n, r) => `${n} bakes ${pick(r, FOODS)} every morning and leaves one on the windowsill for the heroes.`, q: (n) => `What treat does ${n} make at dawn?` }, // prettier-ignore
  { kind: 'item_note', subject: 'npc', fact: (n, r) => `${n} gave the heroes ${pick(r, ITEMS)}, which ${pick(r, POWERS)}.`, q: (n) => `What present did ${n} hand to the party?` }, // prettier-ignore
  { kind: 'item_note', subject: 'place', fact: (p, r) => `The heroes found ${pick(r, ITEMS)} at ${p}; it ${pick(r, POWERS)}.`, q: (p) => `Which treasure did the party discover at ${p}?` }, // prettier-ignore
  { kind: 'npc_fact', subject: 'place', fact: (p, r) => `The way into ${p} is guarded by ${pick(r, CREATURES)}, who let in only travellers who sing.`, q: (p) => `What stands guard at ${p}, and how do you get past?` }, // prettier-ignore
];
const PROMISE: Templ = { kind: 'promise', subject: 'npc', fact: (n, r) => `The heroes promised ${n} to ${pick(r, TASKS)}.` }; // prettier-ignore
const UNFINISHED: Templ = { kind: 'unfinished', subject: 'place', fact: (p, r) => `Nobody knows yet who left ${pick(r, ITEMS)} on the doorstep at ${p}.` }; // prettier-ignore

const isoDay = (n: number) => new Date(Date.UTC(2026, 0, 3) + n * 7 * 86_400_000).toISOString().slice(0, 10); // prettier-ignore

/** The deterministic stand-in for one memory: same seed, same file. */
export function templateMemory(
  sessions: number,
  questions = QUESTIONS_PER_MEMORY,
  seed = sessions,
): MemoryFixture {
  // prettier-ignore
  const r = seededRng(seed);
  const cast: Cast[] = FIRST.flatMap((f, i) => LAST.map((l, j) => ({ name: `${f} ${l}`, role: ROLES[(i + j) % ROLES.length]! }))); // prettier-ignore
  const used = new Set<string>();
  const out: MemoryFixture = { description: `${sessions} synthetic sessions from the seeded template (pnpm eval memory-gen), the stand-in until the Haiku dispatch job's output is committed.`, source: 'template', sessions: [], questions: [] }; // prettier-ignore
  const asked: { session: number; fact: number; t: Templ; subject: string }[] = [];
  for (let s = 1; s <= sessions; s++) {
    const place = pick(r, PLACES);
    const met = [pick(r, cast), pick(r, cast)];
    const facts: Session['facts'] = [];
    for (let k = 0; k < 4; k++) {
      // A fresh (template, subject) pair, so no other fact answers this one's question.
      for (let tries = 0; tries < 50; tries++) {
        const t = pick(r, TEMPLATES);
        const subject = t.subject === 'place' ? pick(r, PLACES) : (k < 2 ? met[k]! : pick(r, cast)).name; // prettier-ignore
        const key = `${TEMPLATES.indexOf(t)}:${subject}`;
        if (used.has(key)) continue;
        used.add(key);
        asked.push({ session: s, fact: facts.length, t, subject });
        facts.push({ kind: t.kind, text: t.fact(subject, r, cast) });
        break;
      }
    }
    if (r(10) <= 3) {
      const t = r(2) === 1 ? PROMISE : UNFINISHED;
      facts.push({ kind: t.kind, text: t.fact(t.subject === 'place' ? place : met[0]!.name, r, cast) }); // prettier-ignore
    }
    const pinned = facts.find((f) => PINNED.includes(f.kind));
    const hp = 6 + r(6);
    out.sessions.push({
      parentLog: [
        `SESSION ${s} — ${isoDay(s)}`,
        `Chapter: ${Math.ceil(s / 8)}`,
        `What happened: The heroes travelled to ${place}. They met ${met[0]!.name} the ${met[0]!.role} and ${met[1]!.name} the ${met[1]!.role}. ${facts[0]?.text ?? ''} They faced ${pick(r, CREATURES)} and talked their way past with a joke.`, // prettier-ignore
        `Where we stopped: At the edge of ${pick(r, PLACES)}, the heroes were about to ${pick(r, TASKS)}.`, // prettier-ignore
        `Hero — Wren, protector, level ${1 + Math.floor(s / 12)} | HP ${hp}/12 | gold ${r(40)} | Hero Tokens ${r(3) - 1}`, // prettier-ignore
        `Hero — Juniper, trickster, level ${1 + Math.floor(s / 12)} | HP ${hp - 1}/10 | gold ${r(40)} | Hero Tokens ${r(3) - 1}`, // prettier-ignore
        `Items and potions: ${pick(r, ITEMS)}, 1 healing potion`,
        `Friends made / enemies met: ${met.map((m) => m.name).join(', ')}; ${pick(r, CREATURES)}`,
        `Unfinished business: ${pinned?.text ?? 'none'}`,
        `DM notes (secret): something is watching from ${pick(r, PLACES)}: ${pick(r, CREATURES)}.`,
      ].join('\n'),
      facts,
    });
  }
  // Questions spread evenly over the sessions, each about one question-able fact.
  for (let i = 0; i < questions; i++) {
    const want = Math.floor(((i + 0.5) * sessions) / questions) + 1;
    const a = asked
      .filter(
        (x) => x.t.q && !out.questions.some((q) => q.session === x.session && q.fact === x.fact),
      ) // prettier-ignore
      .sort((x, y) => Math.abs(x.session - want) - Math.abs(y.session - want))[0];
    if (!a) break;
    out.questions.push({ question: a.t.q!(a.subject), session: a.session, fact: a.fact });
  }
  return out;
}
