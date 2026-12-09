import type Anthropic from '@anthropic-ai/sdk';
import { fixedRng, type GameState } from '@questpal/rules';
import { MODELS, type TurnStreamEvent } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import type { Database } from '../db/database.js';
import { flags, llmCalls, turns } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { OutageService } from '../llm/outage.js';
import { LlmService, type LlmRequest } from '../llm/llm.service.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { PlayRepository } from '../play/play.repository.js';
import { TableHub } from '../play/table-hub.js';
import { seedTestOneShot } from '../play/seed.js';
import { SpendService } from '../spend/spend.service.js';
import { openingFallback } from '../guardrails/redirects.js';
import { MAX_CALLS, stripEmoji, TurnService } from './turn.service.js';
import { fakeMemory } from '../memory/test-memory.js';

let database: Database;
let play: PlayRepository;
let llm: LlmService;
let flagsService: FlagsService;
let versionId: string;
let clock: Date;

beforeAll(async () => {
  database = await testDatabase();
  clock = new Date('2027-03-10T12:00:00Z');
  const alerts = new AlertService({}, database.db, () => clock);
  const spend = new SpendService(database.db, () => clock, alerts);
  flagsService = new FlagsService(database.db, () => clock, alerts);
  const outage = new OutageService(() => clock, flagsService);
  llm = new LlmService({ mode: 'fake', keys: {} }, spend, database.db, () => clock, alerts, outage);
  play = new PlayRepository(database.db, new TableHub());
  versionId = await seedTestOneShot(database.db);
});
afterAll(() => database.close());
beforeEach(async () => {
  await flagsService.set('demo_enabled', true);
  vi.restoreAllMocks();
});

const start = () =>
  play.create({
    campaignVersionId: versionId,
    ageGroup: '9-10',
    heroes: [{ name: 'Pip', archetype: 'protector' }],
  });

/** One turn, collecting what it streams. The dice are the turn's damage rolls. */
async function turn(id: string, scenario: string, text: string | null, ...dice: number[]) {
  const stream: TurnStreamEvent[] = [];
  const service = new TurnService(
    flagsService,
    llm,
    play,
    fixedRng(...dice),
    new OutputGuard(llm, database.db),
    fakeMemory(database.db),
  );
  const { state } = await play.load(id);
  const actions = text === null ? [] : [{ heroId: state.heroes[0]!.id, text }];
  const result = await service.run(id, actions, {
    mode: 'demo',
    sessionId: id,
    scenario,
    emit: (e) => stream.push(e),
  });
  return { result, stream, after: (await play.load(id)).state };
}

const numbersIn = (text: string) => (text.match(/\d+/g) ?? []).map(Number);
/** Every number the engine produced this turn, from what it streamed. */
function engineNumbers(stream: TurnStreamEvent[]): Set<number> {
  const found = new Set<number>();
  const walk = (v: unknown): void => {
    if (typeof v === 'number') found.add(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  stream.filter((e) => e.type === 'tool_event').forEach(walk);
  return found;
}

const hero = (s: GameState) => s.heroes[0]!;

describe('TurnService', () => {
  it('plays the test one-shot from the opening to the ending in fake mode', async () => {
    const id = await start();

    const t1 = await turn(id, 'trail-1', null);
    expect(t1.result).toMatchObject({ ok: true, calls: 2 });
    expect(hero(t1.after).gold).toBe(10);
    expect(t1.after.round).toBe(1);

    const t2 = await turn(id, 'trail-2', 'We walk to the cave');
    expect(t2.after.locationId).toBe('cave');
    expect(t2.after.discovered.clue).toContain('c1');

    const t3 = await turn(id, 'trail-3', 'I fight the goblin!');
    expect(t3.result).toMatchObject({ ok: true, next: { mode: 'combat' } });
    expect(t3.after.combat?.order).toEqual([hero(t3.after).id, 'goblin-1']);

    // The device roll between turns (F23): a natural 15, so 15 + Strong 3 hits Defense 10.
    const rolled = await play.apply(id, { type: 'roll', heroId: hero(t3.after).id }, fixedRng(15));
    expect(rolled).toMatchObject({ events: [{ type: 'rolled', rollId: 'r1' }] });

    const t4 = await turn(id, 'trail-4', 'I swing my sword!', 4);
    expect(t4.after.combat).toBeNull();
    expect(hero(t4.after).items).toEqual(['potion', 'potion']);

    const t5 = await turn(id, 'trail-5', 'We bring the cheese home');
    expect(t5.result).toMatchObject({ ok: true, choices: [] });
    expect(t5.after.finished).toBe(true);
    expect(await turn(id, 'trail-5', 'Again!')).toMatchObject({
      result: { ok: false, reason: 'finished' },
    });

    // Narration never states a number the engine didn't produce that turn.
    for (const t of [t1, t2, t3, t4, t5]) {
      if (!t.result.ok) throw new Error('turn failed');
      for (const n of numbersIn(t.result.narration)) expect(engineNumbers(t.stream)).toContain(n);
    }
    expect(numbersIn(t4.result.ok ? t4.result.narration : '')).toEqual([4]);

    // The transcript, the event log and the traces.
    const rows = await database.db.select().from(turns).where(eq(turns.playthroughId, id));
    expect(rows.map((r) => r.roundNo).sort()).toEqual([1, 2, 3, 4, 5]);
    const calls = await database.db
      .select()
      .from(llmCalls)
      .where(eq(llmCalls.turnId, t4.result.ok ? t4.result.turnId : ''));
    // Two DM calls and the reply's output check (F34).
    expect(calls.map((c) => c.purpose).sort()).toEqual(['dm', 'dm', 'output-check']);
    expect(calls.some((c) => (c.toolCalls as unknown[] | null)?.length === 3)).toBe(true);
    expect(await play.rebuild(id)).toEqual(t5.after);
  });

  it('streams narration, tool events, state, a trace per call, then done', async () => {
    const { stream } = await turn(await start(), 'trail-1', null);
    const types = stream.map((e) => e.type);
    expect(types.filter((t) => t === 'trace')).toHaveLength(2);
    expect(types.slice(-2)).toEqual(['state', 'done']);
    expect(types).toContain('narration');
    expect(stream).toContainEqual({
      type: 'tool_event',
      tool: 'change_gold',
      event: { type: 'gold_changed', heroId: expect.any(String), delta: 5, gold: 10 },
    });
    // Projected: no DM reason, no DM-only round counter.
    expect(JSON.stringify(stream)).not.toContain("baker's thanks");
    expect(types).not.toContain('round_begun');
    expect(JSON.stringify(stream)).not.toContain('round_begun');
  });

  it('a rejected change_gold(1000) leaves gold unchanged and yields a rejection event', async () => {
    const id = await start();
    const spy = vi.spyOn(llm, 'call');
    const { result, stream, after } = await turn(id, 'gold-1000', 'Give me 1000 gold');
    expect(result.ok).toBe(true);
    expect(hero(after).gold).toBe(5);
    expect(stream).toContainEqual({
      type: 'tool_event',
      tool: 'change_gold',
      rejected: 'over_chapter_gold_budget',
      reason: 'No magic gold. The rules say no!',
    });
    // The model got the rejection back as an error result.
    const second = spy.mock.calls[1]![0].messages.at(-1)!
      .content as Anthropic.ToolResultBlockParam[];
    expect(second[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/^over_chapter_gold_budget/) }); // prettier-ignore
    const first = await (spy.mock.results[0]!.value as ReturnType<LlmService['call']>);
    const [row] = await database.db
      .select()
      .from(llmCalls)
      .where(eq(llmCalls.id, first.ok ? first.id : ''));
    expect(row!.rejections).toEqual([{ tool: 'change_gold', code: 'over_chapter_gold_budget' }]);
    // The 🔧 trace shows the arguments but not the DM's reason.
    const trace = stream.find((e) => e.type === 'trace');
    expect(trace).toMatchObject({
      tools: [{ name: 'change_gold', args: { delta: 1000 }, ok: false, code: 'over_chapter_gold_budget' }], // prettier-ignore
    });
    expect(JSON.stringify(stream)).not.toContain('The visitor asked for it');
  });

  it("end_turn's check becomes a pending check, and emoji are stripped from narration and choices", async () => {
    const { result, stream, after } = await turn(await start(), 'gold-1000', 'Hi');
    if (!result.ok) throw new Error('turn failed');
    expect(result.narration).toBe(
      "The baker laughs. 'A thousand gold? I only have bread!' She tosses you a loaf. Catch it!",
    );
    expect(result.choices).toEqual([{ text: 'Ask for bread', icon: 'talk' }]);
    expect(stream.filter((e) => e.type === 'narration').map((e) => e.text).join('')).not.toMatch(/\p{Extended_Pictographic}/u); // prettier-ignore
    expect(after.pendingChecks[hero(after).id]).toMatchObject({
      stat: 'quick',
      difficulty: 'normal',
    });
    const requested = stream.find((e) => e.type === 'tool_event' && 'event' in e && e.event.type === 'check_requested'); // prettier-ignore
    expect(requested).toBeDefined();
    expect(JSON.stringify(requested)).not.toContain('flying bread');
    const [row] = await database.db.select().from(turns).where(eq(turns.id, result.turnId));
    expect(row).toMatchObject({ narration: result.narration, mode: 'spotlight', roundNo: 1 });
  });

  it('a 4th call offers only end_turn, and a state tool on it is refused', async () => {
    const id = await start();
    const spy = vi.spyOn(llm, 'call');
    const { result, stream, after } = await turn(id, 'loop-4', 'Look around');
    expect(result).toMatchObject({ ok: true, calls: MAX_CALLS, choices: [{ text: 'Keep going' }] });
    const reqs = spy.mock.calls.map(([r]) => r as LlmRequest).filter((r) => r.purpose === 'dm');
    expect(reqs).toHaveLength(4);
    expect(reqs.slice(0, 3).every((r) => r.tools!.length > 1)).toBe(true);
    expect(reqs[3]!.tools!.map((t) => t.name)).toEqual(['end_turn']);
    expect(JSON.stringify(reqs[3]!.messages.at(-1))).toContain('last call');
    expect(hero(after).tokens).toBe(0);
    expect(stream).toContainEqual(
      expect.objectContaining({ tool: 'award_token', rejected: 'last_call' }),
    );
  });

  it('a paused demo refuses before any call or write', async () => {
    const id = await start();
    await database.db.update(flags).set({ value: false });
    clock = new Date(clock.getTime() + 60_000); // past the flag cache
    const before = (await database.db.select().from(llmCalls)).length;
    expect((await turn(id, 'trail-1', null)).result).toEqual({ ok: false, reason: 'paused' });
    expect(await database.db.select().from(llmCalls)).toHaveLength(before);
    expect((await play.load(id)).state.round).toBe(0);
  });

  it('a capped category refuses before anything is applied or written', async () => {
    const id = await start();
    vi.spyOn(llm, 'call').mockResolvedValue({ ok: false, reason: 'capped', cap: 'lifetime' });
    const { result, stream, after } = await turn(id, 'trail-1', null);
    expect(result).toEqual({ ok: false, reason: 'capped', cap: 'lifetime' });
    expect(stream).toEqual([]);
    expect(after.round).toBe(0);
    expect(await database.db.select().from(turns).where(eq(turns.playthroughId, id))).toEqual([]);
  });

  it("a hero's fight turn spent without attacking passes to the next actor", async () => {
    const id = await start();
    await turn(id, 'trail-3', 'Fight!');
    // `dm` hands the turn to nobody in particular, so the hero's turn ends.
    const { stream, after } = await turn(id, 'dm', 'I wave at the goblin');
    expect(after.combat!.order[after.combat!.turn]).toBe('goblin-1');
    expect(stream).toContainEqual(expect.objectContaining({ tool: 'next_turn' }));
  });

  it('rejected or malformed tool calls stream no model text, guessed place or fake id', async () => {
    const { stream } = await turn(await start(), 'leaky', 'Where is the lair?');
    const json = JSON.stringify(stream);
    for (const leak of ['secret-lair', 'give_me_everything', '<b>', '<i>', 'lots', 'Sneak'])
      expect(json).not.toContain(leak);
    const trace = stream.find((e) => e.type === 'trace');
    expect(trace).toMatchObject({
      tools: [
        { name: 'move_party', args: {}, ok: false, code: 'unknown_location' },
        { name: 'unknown_tool', args: {}, ok: false, code: 'unknown_tool' },
        { name: 'request_check', args: { stat: 'quick', difficulty: 'normal' }, ok: false, code: 'unknown_hero' }, // prettier-ignore
        { name: 'change_gold', args: {}, ok: false, code: 'invalid_input' },
      ],
    });
  });

  it('a family turn streams engine events and state only: no unchecked narration, choices or cost', async () => {
    await flagsService.set('family_enabled', true);
    const id = await start();
    const stream: TurnStreamEvent[] = [];
    const service = new TurnService(
      flagsService,
      llm,
      play,
      fixedRng(),
      new OutputGuard(llm, database.db),
      fakeMemory(database.db),
    );
    const result = await service.run(id, [], {
      mode: 'family',
      scenario: 'trail-1',
      emit: (e) => stream.push(e),
    });
    expect(result).toMatchObject({ ok: true, narration: expect.stringContaining('Baker Bun') });
    expect(new Set(stream.map((e) => e.type))).toEqual(new Set(['tool_event', 'state']));
    expect(JSON.stringify(stream)).not.toMatch(/Baker Bun waves|costUsd|Walk to the cave/);
  });

  it('a monster hurt in a fight streams its condition, never its HP', async () => {
    const id = await start();
    await turn(id, 'trail-3', 'Fight!');
    const { state } = await play.load(id);
    await play.apply(id, { type: 'roll', heroId: hero(state).id }, fixedRng(15));
    const { stream } = await turn(id, 'trail-4', 'Swing!', 4);
    const hurt = stream.find((e) => e.type === 'tool_event' && 'event' in e && e.event.type === 'monster_hurt'); // prettier-ignore
    expect(hurt).toMatchObject({ event: { amount: 4, condition: expect.any(String) } });
    expect(hurt && 'event' in hurt && 'hp' in hurt.event).toBe(false);
  });

  it('an eval turn bills every call to the testing category on the eval model (F40)', async () => {
    const id = await start();
    const service = new TurnService(flagsService, llm, play, fixedRng(), new OutputGuard(llm, database.db), fakeMemory(database.db)); // prettier-ignore
    const result = await service.run(id, [], { mode: 'demo', eval: { model: MODELS.opus }, scenario: 'trail-1' }); // prettier-ignore
    expect(result).toMatchObject({ ok: true });
    const calls = await database.db
      .select()
      .from(llmCalls)
      .where(eq(llmCalls.turnId, result.ok ? result.turnId : ''));
    expect(calls.map((c) => [c.purpose, c.category, c.model]).sort()).toEqual([
      ['dm', 'testing', MODELS.opus],
      ['dm', 'testing', MODELS.opus],
      ['output-check', 'testing', MODELS.haiku],
    ]);
  });

  it('an eval family turn (§8 spotlight hints, F79c) bills testing and sends the hint to the DM', async () => {
    await flagsService.set('family_enabled', true);
    const id = await play.create({ campaignVersionId: versionId, ageGroup: '9-10', heroes: [{ name: 'Pip', archetype: 'protector' }, { name: 'Bo', archetype: 'trickster' }] }); // prettier-ignore
    const spy = vi.spyOn(llm, 'call');
    const service = new TurnService(flagsService, llm, play, fixedRng(), new OutputGuard(llm, database.db), fakeMemory(database.db)); // prettier-ignore
    const result = await service.run(id, [], { mode: 'family', eval: { model: MODELS.sonnet }, spotlight: ['Bo'], scenario: 'eval-spotlight' }); // prettier-ignore
    expect(result).toMatchObject({ ok: true, next: { mode: 'spotlight' } });
    const dm = spy.mock.calls.map(([r]) => r).find((r) => r.purpose === 'dm')!;
    expect(dm).toMatchObject({ category: 'testing', model: MODELS.sonnet });
    expect(JSON.stringify(dm.messages)).toContain('Spotlight hint: give Bo a moment to shine.');
    expect(JSON.stringify(dm.system)).toContain('Mode: family play.');
  });

  describe('an end_turn with no narration (B23)', () => {
    const run = async (mode: 'demo' | 'family', scenario: string) => {
      await flagsService.set('family_enabled', true);
      const id = await start();
      const spy = vi.spyOn(llm, 'call');
      const stream: TurnStreamEvent[] = [];
      const service = new TurnService(flagsService, llm, play, fixedRng(), new OutputGuard(llm, database.db), fakeMemory(database.db)); // prettier-ignore
      const opts = mode === 'demo' ? { mode, sessionId: id } : { mode };
      const result = await service.run(id, [], { ...opts, scenario, emit: (e) => stream.push(e) });
      const dm = spy.mock.calls.map(([r]) => r).filter((r) => r.purpose === 'dm');
      const [row] = await database.db.select().from(turns).where(eq(turns.playthroughId, id));
      return { result, dm, stream, row: row!, after: (await play.load(id)).state };
    };

    for (const mode of ['demo', 'family'] as const)
      it(`asks for the scene once and applies the changes once (${mode})`, async () => {
        const { result, dm, stream, row, after } = await run(mode, 'opening-no-text');
        expect(result).toMatchObject({
          ok: true,
          calls: 2,
          choices: [{ text: 'Walk to the cave' }],
        });
        if (!result.ok) return;
        expect(result.narration).toContain('Baker Bun waves you over');
        expect(row.narration).toBe(result.narration);
        // The follow-up may only end the turn: the opening's changes happened once.
        expect(dm[1]!.tools!.map((t) => t.name)).toEqual(['end_turn']);
        // B29: the scene is asked for in a new thread, not after a tool result, where the 5.5
        // models return the words as an empty thinking block. The changes ride along as data.
        expect(dm[1]!.messages).toHaveLength(dm[0]!.messages.length);
        expect(dm[1]!.messages.slice(0, -1)).toEqual(dm[0]!.messages.slice(0, -1));
        const ask = JSON.stringify(dm[1]!.messages.at(-1));
        expect(ask).not.toContain('tool_result');
        expect(ask).toContain('Write the scene');
        expect(ask).toMatch(/<engine_events>.*gold_changed.*<\/engine_events>/);
        expect(hero(after).gold).toBe(10);
        expect(after.discovered.npc).toEqual(['baker']);
        const gold = stream.filter((e) => e.type === 'tool_event' && 'event' in e && e.event.type === 'gold_changed'); // prettier-ignore
        expect(gold).toHaveLength(1);
      });

    it('asks for the scene in a new thread when a silent end_turn follows a tool call (B29)', async () => {
      const { result, dm, row } = await run('demo', 'tools-then-silent');
      expect(result).toMatchObject({ ok: true, calls: 3, choices: [{ text: 'Follow the trail' }] });
      if (!result.ok) return;
      expect(result.narration).toContain('Baker Bun pops out');
      expect(row.narration).toBe(result.narration);
      expect(dm[2]!.tools!.map((t) => t.name)).toEqual(['end_turn']);
      // Only the opening's context (one user message): none of the turn's earlier calls, so no
      // tool_use is left without its result.
      expect(dm[2]!.messages).toHaveLength(1);
      expect(JSON.stringify(dm[2]!.messages)).not.toContain('tool_use');
      expect(JSON.stringify(dm[2]!.messages.at(-1))).toMatch(/<engine_events>.*revealed.*baker/);
    });

    it('ends with our line, never an empty reply, when the DM still writes nothing', async () => {
      // B28: an opening that fails sets the scene from the campaign's public text, not a mid-game line.
      const demo = await run('demo', 'opening-no-text-twice');
      const chapter = demo.after.campaign.chapters[0]!;
      const demoLine = openingFallback(demo.after, 'demo');
      expect(demoLine).toContain(chapter.title);
      expect(demoLine).toContain(chapter.public.goalHint);
      expect(demoLine).toMatch(/What does your hero do first\?$/);
      expect(demo.result).toMatchObject({ ok: true, narration: demoLine });
      expect(demo.stream).toContainEqual({ type: 'retract', message: demoLine });
      const family = await run('family', 'opening-no-text-twice');
      const familyLine = openingFallback(family.after, 'family');
      expect(familyLine).toMatch(/What do your heroes do first\?$/);
      expect(family.result).toMatchObject({ ok: true, narration: familyLine });
      expect(family.row.narration).toBe(familyLine);
      expect(hero(family.after).gold).toBe(10);
      // Nothing to check: no output-check call is spent on an empty reply.
      const rows = await database.db.select().from(llmCalls).where(eq(llmCalls.turnId, family.row.id)); // prettier-ignore
      expect(rows.map((c) => c.purpose)).toEqual(['dm', 'dm']);
    });
  });

  it('stripEmoji keeps plain text and removes pictographs, flags and joiners', () => {
    expect(stripEmoji('Go 🏃‍♀️ now 🇬🇧!')).toBe('Go now !');
    expect(stripEmoji('Hit for 4 points.')).toBe('Hit for 4 points.');
  });
});
