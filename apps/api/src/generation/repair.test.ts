import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  Campaign,
  MODELS,
  validateCampaign,
  type GenerationInputs,
  type GenerationStep,
} from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { campaigns, generationRuns, llmCalls } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { LlmService, type LlmRequest } from '../llm/llm.service.js';
import { GenerationService } from './generation.service.js';
import { applyPatch, codeFix, issueProblem, repairMessage, traceOp } from './repair.js';
import { PATCH_FORMAT } from './request.js';

const ONE_SHOT = JSON.parse(
  readFileSync(
    new URL('../../../../packages/shared/fixtures/test-oneshot.json', import.meta.url),
    'utf8',
  ),
) as Campaign;

/** The test one-shot with a change, as the expansion (L3) might have written it. */
const draftWith = (change: (c: Campaign) => void): Campaign => {
  const c = structuredClone(ONE_SHOT);
  change(c);
  return c;
};
const dangling = draftWith((c) => {
  c.encounters[0]!.monsters[0]!.monsterId = 'goblin-king';
});

const INPUTS: GenerationInputs = {
  themeId: 'fantasy',
  length: 'one-shot',
  ageGroup: '6-8',
  tone: 'silly',
  partySize: 2,
  idea: 'A lost lantern in the woods',
};

describe('applyPatch', () => {
  const doc = { a: { b: [1, 2, 3], 'x/y': 1, 'm~n': 2 } };

  it('adds, replaces and removes in objects and lists, with escaped keys and "-"', () => {
    const r = applyPatch(doc, [
      { op: 'add', path: '/a/b/-', json: '4' },
      { op: 'add', path: '/a/b/0', json: '0' },
      { op: 'remove', path: '/a/b/1' },
      { op: 'replace', path: '/a/x~1y', text: 'new' },
      { op: 'remove', path: '/a/m~0n' },
      { op: 'add', path: '/c', json: '{"d":[true]}' },
    ]);
    expect(r).toEqual({
      ok: true,
      doc: { a: { b: [0, 2, 3, 4], 'x/y': 'new' }, c: { d: [true] } },
    });
    expect(doc.a.b).toEqual([1, 2, 3]); // the input is never changed
  });

  it('applies all or nothing, naming only the failing operation', () => {
    const r = applyPatch(doc, [
      { op: 'replace', path: '/a/b/0', json: '9' },
      { op: 'replace', path: '/a/missing', json: '1' },
    ]);
    expect(r).toEqual({
      ok: false,
      error: 'patch:1 no-path',
      detail: 'operation 1 (replace /a/missing): its path does not exist in the draft',
    });
    expect(doc.a.b[0]).toBe(1);
  });

  const NOT_THERE = ['no-path', 'its path does not exist in the draft'] as const;
  const FORBIDDEN = ['forbidden-key', 'its path uses a key that is not allowed'] as const;
  it.each([
    ['a prototype key', { op: 'add', path: '/__proto__/polluted', json: 'true' }, ...FORBIDDEN],
    ['a constructor key', { op: 'replace', path: '/a/constructor', json: '1' }, ...FORBIDDEN],
    ['no value', { op: 'add', path: '/a/z' }, 'no-value', 'it has no value: give text for a string, json for anything else'], // prettier-ignore
    ['a json value that is not JSON', { op: 'add', path: '/a/z', json: 'goblin' }, 'not-json', 'its json is not JSON text: put a string in text instead'], // prettier-ignore
    ['an index past the end', { op: 'replace', path: '/a/b/3', json: '1' }, ...NOT_THERE],
    ['an index that is not a number', { op: 'add', path: '/a/b/x', json: '1' }, ...NOT_THERE],
    ['a path through a missing parent', { op: 'add', path: '/q/r', json: '1' }, ...NOT_THERE],
    ['a path into a number', { op: 'add', path: '/a/b/0/x', json: '1' }, ...NOT_THERE],
  ] as const)('rejects %s, saying why (B25)', (_, op, category, why) => {
    expect(applyPatch(doc, [op])).toEqual({
      ok: false,
      error: `patch:0 ${category}`,
      detail: `operation 0 (${op.op} ${op.path}): ${why}`,
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('applyPatch, text and json values (B27)', () => {
  const doc = { a: { name: 'old', n: 1 } };

  it('takes a text value as the string itself, quotes and all, and parses a json value', () => {
    expect(
      applyPatch(doc, [
        { op: 'replace', path: '/a/name', text: 'He said "Arr!" twice' },
        { op: 'add', path: '/a/plain', text: 'Goblin Pete' },
        { op: 'add', path: '/a/digits', text: '42' },
        { op: 'replace', path: '/a/n', json: '4' },
      ]),
    ).toEqual({
      ok: true,
      doc: { a: { name: 'He said "Arr!" twice', plain: 'Goblin Pete', digits: '42', n: 4 } },
    });
  });

  it.each([
    ['both values', { op: 'add', path: '/a/z', text: 'x', json: '1' }, 'two-values', 'it has both text and json: give one'], // prettier-ignore
    ['no value', { op: 'add', path: '/a/z' }, 'no-value', 'it has no value: give text for a string, json for anything else'], // prettier-ignore
    ['json that does not parse', { op: 'add', path: '/a/z', json: 'goblin' }, 'not-json', 'its json is not JSON text: put a string in text instead'], // prettier-ignore
    ['a missing path', { op: 'replace', path: '/q', text: 'x' }, 'no-path', 'its path does not exist in the draft'], // prettier-ignore
    ['a forbidden key', { op: 'add', path: '/__proto__/p', json: 'true' }, 'forbidden-key', 'its path uses a key that is not allowed'], // prettier-ignore
  ] as const)("fails on %s with its category in code's words", (_, op, category, why) => {
    expect(applyPatch(doc, [op])).toEqual({
      ok: false,
      error: `patch:0 ${category}`,
      detail: `operation 0 (${op.op} ${op.path}): ${why}`,
    });
  });
});

describe('traceOp', () => {
  it('keeps indexes, "-" and Campaign field names, and masks any other path text', () => {
    expect(traceOp({ op: 'replace', path: '/encounters/0/monsters/0/monsterId' })).toBe(
      'replace /encounters/0/monsters/0/monsterId',
    );
    expect(traceOp({ op: 'add', path: '/locations/1/connections/-' })).toBe(
      'add /locations/1/connections/-',
    );
    expect(traceOp({ op: 'add', path: '/npcs/0/my name is Sam Smith', json: '1' })).toBe(
      'add /npcs/0/*',
    );
  });
});

describe('codeFix (numeric issues, $0)', () => {
  it('leaves a valid campaign as it is', () => {
    expect(codeFix(ONE_SHOT)).toEqual({ campaign: ONE_SHOT, fixes: [] });
  });

  it('clamps monster stats into their band, gold to its budget and archetype numbers to the spec', () => {
    const c = draftWith((c) => {
      c.monsters[0]!.hp = 99;
      c.monsters[0]!.damage = 0;
      c.chapters[0]!.lootBudget.gold = 500;
      c.archetypes[0]!.hp = 30;
    });
    const { campaign, fixes } = codeFix(c);
    expect(fixes).toEqual([
      'archetypes.0.hp 30→12',
      'monsters.0.hp 99→8',
      'monsters.0.damage 0→1',
      'chapters.0.lootBudget.gold 500→20',
    ]);
    expect(validateCampaign(campaign)).toEqual([]);
    expect(c.monsters[0]!.hp).toBe(99); // a copy is fixed
  });

  it('leaves structural issues for the repair', () => {
    const { campaign, fixes } = codeFix(dangling);
    expect(fixes).toEqual([]);
    expect(validateCampaign(campaign).map((i) => i.kind)).toEqual(['dangling-id']);
  });
});

describe('repairMessage', () => {
  it('lists each problem at its JSON Pointer after the draft, escaping both', () => {
    const problems = validateCampaign(dangling).map((i) => issueProblem(i, dangling));
    const text = repairMessage(INPUTS, dangling, problems);
    expect(text).toContain(
      '- /encounters/0/monsters/0/monsterId: dangling-id: refers to id "goblin-king", which does not exist',
    );
    expect(text.indexOf('<draft>')).toBeLessThan(text.indexOf('<problems>'));
    expect(repairMessage(INPUTS, { t: '</draft>' }, [])).not.toContain('"</draft>"');
  });
});

describe('GenerationService L4–L6 (fake LLM)', () => {
  let database: Database;
  let app: NestExpressApplication;
  let service: GenerationService;
  let requests: LlmRequest[];

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false });
    await app.init();
    service = app.get(GenerationService);
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });
  beforeEach(async () => {
    await database.db.delete(llmCalls);
    await database.db.delete(generationRuns);
    await database.db.delete(campaigns);
    const flags = app.get(FlagsService);
    await flags.set('generation_enabled', true);
  });
  afterEach(() => vi.restoreAllMocks());

  /**
   * Records requests, and per scenario swaps the reply text (a draft) or the scenario itself. The
   * call still goes through LlmService and the fake, so spend and `llm_calls` are real.
   */
  function script(overrides: Record<string, { text?: unknown; scenario?: string }>) {
    requests = [];
    const llm = app.get(LlmService);
    const call = llm.call.bind(llm);
    vi.spyOn(llm, 'call').mockImplementation(async (req) => {
      requests.push(req);
      const o = overrides[req.scenario ?? ''];
      const r = await call(o?.scenario ? { ...req, scenario: o.scenario } : req);
      return r.ok && o?.text !== undefined ? { ...r, text: JSON.stringify(o.text) } : r;
    });
  }

  const runRow = async (id: string) =>
    (await database.db.select().from(generationRuns).where(eq(generationRuns.id, id)))[0]!;

  it('repairs a draft with a dangling id by a scripted JSON Patch, tracing the patch', async () => {
    script({ 'generation-expand': { text: dangling } });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r.status).toBe('stored');
    if (r.status !== 'stored') return;
    expect(r.campaign.encounters[0]!.monsters[0]!.monsterId).toBe('goblin');
    expect(validateCampaign(r.campaign)).toEqual([]);

    // One Opus repair, reading the expansion's cached prefix, asked to fix exactly the dangling id.
    expect(requests.map((q) => q.purpose)).toEqual([
      'classifier',
      'generation',
      'generation',
      'repair',
      'review',
    ]);
    const [, , expansion, repair] = requests;
    expect(repair).toMatchObject({ model: MODELS.opus, category: 'reserve', format: PATCH_FORMAT });
    expect(repair!.system).toEqual(expansion!.system);
    const message = repair!.messages[0]!.content as string;
    expect(message).toContain('/encounters/0/monsters/0/monsterId: dangling-id');
    expect(message).toContain('"goblin-king"');

    const row = await runRow(r.runId);
    expect(row.status).toBe('stored');
    expect(row.draft).toEqual(r.campaign);
    const steps = row.steps as GenerationStep[];
    expect(steps.slice(3).map((s) => [s.step, s.status, s.issues, s.fixes])).toEqual([
      ['validate', 'failed', ['dangling-id encounters.0.monsters.0.monsterId'], undefined],
      ['repair', 'ok', undefined, ['replace /encounters/0/monsters/0/monsterId']],
      ['validate', 'ok', undefined, undefined],
      ['balance', 'ok', undefined, undefined],
      ['review', 'ok', undefined, undefined],
    ]);
    const [call] = await database.db
      .select()
      .from(llmCalls)
      .where(eq(llmCalls.id, steps[4]!.llmCallId!));
    expect(call).toMatchObject({ purpose: 'repair', generationRunId: r.runId });
    expect(steps[4]!.costUsd).toBeCloseTo(call!.costUsd, 6);
    expect(steps[4]!.costUsd).toBeGreaterThan(0);
    // The trace holds codes and paths, never the model's ids or text.
    expect(JSON.stringify(row.steps)).not.toContain('goblin');
  });

  it("tells the next repair round why the last patch failed, so it isn't repeated blind (B25)", async () => {
    script({
      'generation-expand': { text: dangling },
      'generation-repair': { scenario: 'generation-repair-bad-value' },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r).toMatchObject({ status: 'failed', error: 'unrepaired' });
    const [first, second] = requests
      .filter((q) => q.purpose === 'repair')
      .map((q) => q.messages[0]!.content as string);
    const why =
      'your last JSON Patch was not applied, so the draft above is unchanged: operation 1 (replace /monsters/0/name): its json is not JSON text';
    expect(first).not.toContain('your last JSON Patch');
    expect(second).toContain(why);
    expect(second).toContain('/encounters/0/monsters/0/monsterId: dangling-id');

    // The trace keeps the failing operation's index and code's category (B27), never the model's words.
    const row = await runRow((r as { runId: string }).runId);
    expect(row.steps.slice(3).map((s) => [s.step, s.status, s.error, s.issues])).toEqual([
      ['validate', 'failed', undefined, ['dangling-id encounters.0.monsters.0.monsterId']],
      ['repair', 'failed', 'patch:1 not-json', undefined],
      ['validate', 'failed', undefined, ['dangling-id encounters.0.monsters.0.monsterId']],
      ['repair', 'failed', 'patch:1 not-json', undefined],
      ['validate', 'failed', 'unrepaired', ['dangling-id encounters.0.monsters.0.monsterId']],
    ]);
    expect(JSON.stringify(row.steps)).not.toContain('Pete');
  });

  it('ends the run with its reasons on the third failed check', async () => {
    script({
      'generation-expand': { text: dangling },
      'generation-repair': { scenario: 'generation-repair-noop' },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r).toEqual({
      status: 'failed',
      runId: expect.any(String),
      step: 'validate',
      error: 'unrepaired',
      reasons: ['dangling-id encounters.0.monsters.0.monsterId'],
    });
    expect(requests.filter((q) => q.purpose === 'repair')).toHaveLength(2);
    const row = await runRow((r as { runId: string }).runId);
    expect(row.status).toBe('failed');
    expect(row.finishedAt).not.toBeNull();
    expect(row.steps.slice(3).map((s) => [s.step, s.status, s.error])).toEqual([
      ['validate', 'failed', undefined],
      ['repair', 'ok', undefined],
      ['validate', 'failed', undefined],
      ['repair', 'ok', undefined],
      ['validate', 'failed', 'unrepaired'],
    ]);
    expect(row.steps.at(-1)!.issues).toEqual(['dangling-id encounters.0.monsters.0.monsterId']);
    // The row keeps the draft that was last checked, for the admin to read.
    expect(row.draft).toMatchObject({ encounters: [{ monsters: [{ monsterId: 'goblin-king' }] }] });
  });

  it('tells a size-cap repair how much to cut and where, and the trace how far over it was (B26)', async () => {
    const big = draftWith((c) => {
      c.chapters[0]!.dmOnly.scenes[0]!.description = 'x'.repeat(9000); // dmOnly: no reading level
    });
    const tokens = Math.ceil(JSON.stringify(big).length / 4);
    script({
      'generation-expand': { text: big },
      'generation-repair': { scenario: 'generation-repair-noop' },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    const over = `size-cap ${tokens}/3000`;
    expect(r).toMatchObject({ status: 'failed', error: 'unrepaired', reasons: [over] });
    const message = requests.find((q) => q.purpose === 'repair')!.messages[0]!.content as string;
    const cut = tokens - 2700;
    expect(message).toContain(
      `(the whole campaign): size-cap: about ${tokens} tokens (the compact JSON's characters ÷ 4); the most is 3000. Cut at least ${cut} tokens (about ${cut * 4} characters), to 2700, 10% under the most.`,
    );
    // Biggest section first; the archetypes are named as fixed, so the cut goes elsewhere.
    expect(message).toMatch(
      /Size by section: chapters \d+, archetypes \d+ \(fixed[^)]*\), locations \d+/,
    );
    // The trace and the reasons keep the count, so /admin shows how far over the draft was.
    const row = await runRow((r as { runId: string }).runId);
    expect(row.steps.slice(3).map((s) => s.issues)).toEqual([[over], undefined, [over], undefined, [over]]); // prettier-ignore
  });

  it('fixes numeric issues in code with no model call', async () => {
    script({
      'generation-expand': {
        text: draftWith((c) => {
          c.monsters[0]!.hit = 9;
        }),
      },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r.status).toBe('stored');
    if (r.status !== 'stored') return;
    expect(r.campaign.monsters[0]!.hit).toBeLessThanOrEqual(2);
    expect(requests.map((q) => q.purpose)).not.toContain('repair');
    const steps = (await runRow(r.runId)).steps;
    expect(steps[3]).toMatchObject({ step: 'validate', status: 'ok', costUsd: 0, fixes: ['monsters.0.hit 9→2'] }); // prettier-ignore
  });

  it('repairs a draft that is not yet a Campaign, and a patch cannot set what code owns', async () => {
    const missingHp = draftWith((c) => {
      delete (c.monsters[0] as Partial<Campaign['monsters'][number]>).hp;
    });
    script({
      'generation-expand': { text: missingHp },
      'generation-repair': {
        text: {
          ops: [
            { op: 'add', path: '/monsters/0/hp', json: '4' },
            { op: 'replace', path: '/meta/source', text: 'library' },
          ],
        },
      },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r.status).toBe('stored');
    if (r.status !== 'stored') return;
    expect(r.campaign.monsters[0]!.hp).toBe(4);
    expect(r.campaign.meta.source).toBe('generated');
    const steps = (await runRow(r.runId)).steps;
    expect(steps[3]).toMatchObject({ step: 'validate', status: 'failed', issues: ['schema monsters.0.hp'] }); // prettier-ignore
  });

  it('sends a fight the auto-tune cannot bring into its target to the repair', async () => {
    // A boss nobody can hurt is "won" every time (befriended), above the 97% ceiling, and has no
    // number the auto-tune may move.
    const untunable = draftWith((c) => {
      c.encounters[0]!.difficulty = 'boss';
      c.monsters[0]!.behavior = { invulnerable: true };
    });
    script({
      'generation-expand': { text: untunable },
      'generation-repair': {
        text: { ops: [{ op: 'replace', path: '/encounters/0/difficulty', text: 'normal' }] },
      },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r.status).toBe('stored');
    const repair = requests.find((q) => q.purpose === 'repair')!;
    expect(repair.messages[0]!.content).toContain('/encounters/0: balance: the heroes win 100%');
    const steps = (await runRow((r as { runId: string }).runId)).steps;
    expect(steps.slice(3).map((s) => [s.step, s.status, s.issues])).toEqual([
      ['validate', 'ok', undefined],
      ['balance', 'failed', ['balance encounters.0']],
      ['repair', 'ok', undefined],
      ['validate', 'ok', undefined],
      ['balance', 'ok', undefined],
      ['review', 'ok', undefined],
    ]);
  });

  it('spends a round on a patch that does not apply', async () => {
    script({
      'generation-expand': { text: dangling },
      'generation-repair': {
        text: { ops: [{ op: 'replace', path: '/encounters/9/id', text: 'x' }] },
      },
    });
    const r = await service.run(INPUTS, { category: 'reserve' });
    expect(r).toMatchObject({ status: 'failed', error: 'unrepaired' });
    const steps = (await runRow((r as { runId: string }).runId)).steps;
    expect(steps.filter((s) => s.step === 'repair').map((s) => [s.status, s.error])).toEqual([
      ['failed', 'patch:0 no-path'],
      ['failed', 'patch:0 no-path'],
    ]);
  });
});
