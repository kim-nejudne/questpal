// F31: the hand-written fantasy demo one-shot. It validates, fits the size cap, seeds as a library
// one-shot that /demo offers, and the fake DM plays it from the opening to the ending.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { balanceReport, fixedRng } from '@questpal/rules';
import {
  Campaign,
  DEMO_ONE_SHOT_IDS,
  estimateTokens,
  SIZE_CAPS,
  validateCampaign,
  type DemoOneShotCard,
  type TurnStreamEvent,
} from '@questpal/shared';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AlertService } from '../alerts/alert.service.js';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { LlmService } from '../llm/llm.service.js';
import { OutageService } from '../llm/outage.js';
import { fakeMemory } from '../memory/test-memory.js';
import { rollFor } from '../play/dice.js';
import { PlayRepository } from '../play/play.repository.js';
import { seedLibraryContent } from '../play/seed.js';
import { TableHub } from '../play/table-hub.js';
import { SpendService } from '../spend/spend.service.js';
import { TurnService } from '../turns/turn.service.js';
import { NO_DEMO_LIMITS } from './limits.js';

const require = createRequire(import.meta.url);
const json = JSON.parse(
  readFileSync(require.resolve('@questpal/shared/content/oneshots/fantasy.json'), 'utf8'),
) as unknown;
const oneShot = Campaign.parse(json);

describe('fantasy one-shot content', () => {
  it('passes validate-campaign with zero issues, for ages 7–11 and at the 9–10 reading level', () => {
    expect(oneShot.meta).toMatchObject({
      id: 'fantasy-oneshot',
      themeId: 'fantasy',
      ageRange: { min: 7, max: 11 },
      length: 'one-shot',
      source: 'library',
    });
    expect(validateCampaign(oneShot)).toEqual([]);
    const at910 = { ...oneShot, meta: { ...oneShot.meta, ageRange: { min: 9, max: 10 } } };
    expect(validateCampaign(at910)).toEqual([]);
  });

  it('fits the one-shot size cap', () => {
    expect(estimateTokens(oneShot)).toBeLessThanOrEqual(SIZE_CAPS['one-shot']);
  });

  it('uses the fantasy archetype names and a fight the parties win', () => {
    expect(oneShot.archetypes.map((a) => a.themedName)).toEqual([
      'Knight',
      'Ranger',
      'Rogue',
      'Wizard',
    ]);
    for (const e of balanceReport(oneShot, { seed: 1 })) expect(e).toMatchObject({ ok: true });
  });

  it('is a demo one-shot', () => {
    expect(DEMO_ONE_SHOT_IDS).toContain(oneShot.meta.id);
  });
});

describe('fantasy one-shot on /demo', () => {
  let app: NestExpressApplication;
  let base: string;

  beforeAll(async () => {
    const database = await testDatabase();
    await seedLibraryContent(database.db);
    app = await createApp(database, { logger: false, demo: { limits: NO_DEMO_LIMITS } });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    await app.get(FlagsService).set('demo_enabled', true);
  });
  afterAll(() => app.close());

  it('is offered as a library one-shot and starts a session, public fields only', async () => {
    const cards = (await (await fetch(`${base}/api/demo/one-shots`)).json()) as DemoOneShotCard[];
    expect(cards.find((c) => c.id === 'fantasy-oneshot')).toMatchObject({
      id: 'fantasy-oneshot',
      title: 'The Honey Fair Muddle',
      skin: 'fantasy',
      heroes: [{ name: 'Knight' }, { name: 'Ranger' }, { name: 'Rogue' }, { name: 'Wizard' }],
    });
    const res = await fetch(`${base}/api/demo/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({
        oneShotId: 'fantasy-oneshot',
        archetype: 'protector',
        ageGroup: '9-10',
        turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX', // Cloudflare's test token
      }),
    });
    expect(res.status).toBe(201);
    const raw = JSON.stringify([cards, await res.json()]);
    expect(raw).not.toMatch(/dmOnly|bigSecret|Fuzz|hoping to sell/);
  });
});

describe('fantasy one-shot in play', () => {
  let database: Database;
  let play: PlayRepository;
  let llm: LlmService;
  let flags: FlagsService;
  let versionId: string;
  const clock = new Date('2027-03-10T12:00:00Z');

  beforeAll(async () => {
    database = await testDatabase();
    const alerts = new AlertService({}, database.db, () => clock);
    const spend = new SpendService(database.db, () => clock, alerts);
    flags = new FlagsService(database.db, () => clock, alerts);
    const outage = new OutageService(() => clock, flags);
    llm = new LlmService({ mode: 'fake', keys: {} }, spend, database.db, () => clock, alerts, outage); // prettier-ignore
    play = new PlayRepository(database.db, new TableHub());
    versionId = (await seedLibraryContent(database.db))[0]!;
    await flags.set('demo_enabled', true);
  });
  afterAll(() => database.close());

  it('seeds once, however often it runs', async () => {
    expect((await seedLibraryContent(database.db))[0]).toBe(versionId);
  });

  async function turn(id: string, scenario: string, text: string | null, ...dice: number[]) {
    const stream: TurnStreamEvent[] = [];
    const service = new TurnService(
      flags,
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
    if (!result.ok) throw new Error(`${scenario} failed: ${JSON.stringify(result)}`);
    const rejected = stream.filter((e) => e.type === 'tool_event' && 'rejected' in e);
    expect(rejected, scenario).toEqual([]);
    return { result, after: (await play.load(id)).state };
  }

  it('plays from the opening to the ending with the fake DM', async () => {
    // A demo party: the visitor's Knight and the AI companion Wizard (COMPANION_FOR).
    const id = await play.create({
      campaignVersionId: versionId,
      ageGroup: '9-10',
      heroes: [
        { name: 'Wren', archetype: 'protector' },
        { name: 'Wizard', archetype: 'brain', isCompanion: true },
      ],
    });

    const t1 = await turn(id, 'fantasy-1', null);
    expect(t1.after.heroes[0]!.items).toContain('honey-cake');
    expect(t1.after.discovered.clue).toContain('c-paws');

    const t2 = await turn(id, 'fantasy-2', 'We follow the paw prints');
    expect(t2.after.locationId).toBe('bee-meadow');
    const wizard = t2.after.heroes[1]!.id;
    expect(Object.keys(t2.after.pendingChecks)).toEqual([wizard]);

    // The Wizard's device roll: a natural 15 + Clever 3 beats the 9–10 normal target.
    expect(await rollFor(play, id, wizard, fixedRng(15))).toMatchObject({
      d20: 15,
      check: { success: true },
    });

    const t3 = await turn(id, 'fantasy-3', 'I hum a calm song to the bees');
    expect(t3.after.locationId).toBe('old-mill');
    expect(t3.after.heroes[1]!.tokens).toBe(1);

    const t4 = await turn(id, 'fantasy-4', 'I give Snik the honey cake');
    expect(t4.after.combat).toBeNull();
    expect(t4.after.heroes[0]!.items).not.toContain('honey-cake');

    const t5 = await turn(id, 'fantasy-5', 'We help the crying bear cub');
    expect(t5.after.heroes[0]!.items).toContain('lucky-coin');
    expect(t5.after.discovered.npc).toContain('fuzz');

    const t6 = await turn(id, 'fantasy-6', 'We carry the honey home');
    expect(t6.result).toMatchObject({ ok: true, choices: [] });
    expect(t6.after).toMatchObject({ locationId: 'oakhollow', finished: true });
    expect(await play.rebuild(id)).toEqual(t6.after);
  });
});
