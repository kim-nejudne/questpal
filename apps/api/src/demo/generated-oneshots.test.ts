// F52: the sci-fi and pirates demo one-shots Kim generated, approved and exported from /admin. Each
// validates, fits the size cap, seeds under its demo slug so /demo offers three themes, and the
// fake DM plays it from the opening to the ending.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { balanceReport, fixedRng } from '@questpal/rules';
import {
  Campaign,
  DEMO_ONE_SHOT_IDS,
  DEMO_THEME_SLUGS,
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
const load = (theme: string) =>
  Campaign.parse(
    JSON.parse(
      readFileSync(require.resolve(`@questpal/shared/content/oneshots/${theme}.json`), 'utf8'),
    ),
  );
const scifi = load('scifi');
const pirates = load('pirates');

describe.each([
  { oneShot: scifi, themeId: 'scifi', title: 'The Humming Moon Station', names: ['Star Guard', 'Laser Scout', 'Stowaway', 'Astro-Scientist'] }, // prettier-ignore
  { oneShot: pirates, themeId: 'pirates', title: 'The Lantern of Fogbell Cove', names: ['Swashbuckler', 'Lookout', 'Scallywag', 'Sea Witch'] }, // prettier-ignore
] as const)('$themeId one-shot content', ({ oneShot, themeId, title, names }) => {
  it('is the approved export under its demo slug, and validates with zero issues', () => {
    expect(oneShot.meta).toMatchObject({
      id: DEMO_THEME_SLUGS[themeId],
      title,
      themeId,
      ageRange: { min: 9, max: 10 },
      length: 'one-shot',
      source: 'generated',
      approval: { approvedBy: 'admin' },
    });
    expect(DEMO_ONE_SHOT_IDS).toContain(oneShot.meta.id);
    expect(validateCampaign(oneShot)).toEqual([]);
  });

  it('fits the one-shot size cap, with its theme names and fights the party wins', () => {
    expect(estimateTokens(oneShot)).toBeLessThanOrEqual(SIZE_CAPS['one-shot']);
    expect(oneShot.archetypes.map((a) => a.themedName)).toEqual(names);
    for (const e of balanceReport(oneShot, { seed: 1 })) expect(e).toMatchObject({ ok: true });
  });
});

describe('/demo with the generated one-shots', () => {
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

  it('offers three themes, each starting a session with public fields only', async () => {
    const all = (await (await fetch(`${base}/api/demo/one-shots`)).json()) as DemoOneShotCard[];
    const cards = all.filter((c) => c.id !== 'test-oneshot'); // PGlite only; production never has it
    expect(cards.map((c) => [c.id, c.skin])).toEqual([
      ['fantasy-oneshot', 'fantasy'],
      ['scifi-oneshot', 'scifi'],
      ['pirates-oneshot', 'pirates'],
    ]);
    expect(cards[1]).toMatchObject({ title: scifi.meta.title, heroes: [{ name: 'Star Guard' }, { name: 'Laser Scout' }, { name: 'Stowaway' }, { name: 'Astro-Scientist' }] }); // prettier-ignore
    for (const oneShotId of ['scifi-oneshot', 'pirates-oneshot']) {
      const res = await fetch(`${base}/api/demo/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({
          oneShotId,
          archetype: 'trickster',
          ageGroup: '9-10',
          turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX', // Cloudflare's test token
        }),
      });
      expect(res.status, oneShotId).toBe(201);
      expect(JSON.stringify(await res.json())).not.toMatch(/dmOnly|bigSecret|Glowmoth|MARLOW/);
    }
    expect(JSON.stringify(cards)).not.toMatch(/dmOnly|bigSecret|Glowmoth|stole/);
  });
});

describe('generated one-shots in play', () => {
  let database: Database;
  let play: PlayRepository;
  let llm: LlmService;
  let flags: FlagsService;
  let ids: string[];
  const clock = new Date('2027-03-10T12:00:00Z');

  beforeAll(async () => {
    database = await testDatabase();
    const alerts = new AlertService({}, database.db, () => clock);
    const spend = new SpendService(database.db, () => clock, alerts);
    flags = new FlagsService(database.db, () => clock, alerts);
    const outage = new OutageService(() => clock, flags);
    llm = new LlmService({ mode: 'fake', keys: {} }, spend, database.db, () => clock, alerts, outage); // prettier-ignore
    play = new PlayRepository(database.db, new TableHub());
    ids = await seedLibraryContent(database.db); // LIBRARY_CONTENT order: [2] sci-fi, [3] pirates
    await flags.set('demo_enabled', true);
  });
  afterAll(() => database.close());

  it('seeds once, however often it runs', async () => {
    expect(await seedLibraryContent(database.db)).toEqual(ids);
  });

  async function turn(id: string, scenario: string, text: string | null) {
    const stream: TurnStreamEvent[] = [];
    const service = new TurnService(
      flags,
      llm,
      play,
      fixedRng(),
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

  // A demo party: the visitor's protector and the AI companion brain (COMPANION_FOR).
  const party = (campaignVersionId: string, names: [string, string]) =>
    play.create({
      campaignVersionId,
      ageGroup: '9-10',
      heroes: [
        { name: names[0], archetype: 'protector' },
        { name: names[1], archetype: 'brain', isCompanion: true },
      ],
    });

  it('plays the sci-fi one-shot from the opening to the ending with the fake DM', async () => {
    const id = await party(ids[2]!, ['Nova', 'Astro-Scientist']);

    const t1 = await turn(id, 'scifi-1', null);
    expect(t1.after.discovered.npc).toContain('bolt');

    const t2 = await turn(id, 'scifi-2', 'I flash my shield light at the bots');
    expect(t2.after).toMatchObject({ combat: null, locationId: 'robot-garden' });
    expect(t2.after.heroes[0]!.items).toContain('moon-snack');
    expect(t2.after.discovered.clue).toContain('blinking-lights');

    const t3 = await turn(id, 'scifi-3', 'We dance with the robots');
    expect(t3.after.heroes[1]!.items).toContain('hum-tuner');
    expect(t3.after.heroes[1]!.tokens).toBe(1);

    const t4 = await turn(id, 'scifi-4', 'I play the Hum Tuner for Big Sprout');
    expect(t4.after).toMatchObject({ combat: null, locationId: 'power-core' });
    expect(t4.after.discovered.npc).toContain('glimmer');

    const t5 = await turn(id, 'scifi-5', 'We make Glimmer a warm nest');
    expect(t5.result).toMatchObject({ ok: true, choices: [] });
    expect(t5.after.finished).toBe(true);
    expect(t5.after.heroes[1]!.items).toContain('glow-scale');
    expect(await play.rebuild(id)).toEqual(t5.after);
  });

  it('plays the pirates one-shot from the opening to the ending with the fake DM', async () => {
    const id = await party(ids[3]!, ['Finn', 'Sea Witch']);

    const t1 = await turn(id, 'pirates-1', null);
    expect(t1.after.discovered.npc).toContain('old-tamsin');

    const t2 = await turn(id, 'pirates-2', 'We sail out to the green light');
    expect(t2.after.locationId).toBe('crab-rock');
    const witch = t2.after.heroes[1]!.id;
    expect(Object.keys(t2.after.pendingChecks)).toEqual([witch]);

    // The Sea Witch's device roll: a natural 18 + Quick 1 beats the 9–10 normal target.
    expect(await rollFor(play, id, witch, fixedRng(18))).toMatchObject({
      d20: 18,
      check: { success: true },
    });

    const t3 = await turn(id, 'pirates-3', 'I row quietly past the crabs');
    expect(t3.after.locationId).toBe('salty-sock');
    expect(t3.after.heroes[1]!.tokens).toBe(1);

    const t4 = await turn(id, 'pirates-4', 'I offer Pickles a cracker');
    expect(t4.after.combat).toBeNull();
    expect(t4.after.heroes[0]!.items).not.toContain('crackers');
    expect(t4.after.discovered.clue).toContain('bell-in-nest');

    const t5 = await turn(id, 'pirates-5', 'I show Marlow her bell');
    expect(t5.result).toMatchObject({ ok: true, choices: [] });
    expect(t5.after).toMatchObject({ locationId: 'marlow-ship', finished: true, combat: null });
    expect(await play.rebuild(id)).toEqual(t5.after);
  });
});
