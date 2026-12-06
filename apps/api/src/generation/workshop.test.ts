// F50: the public `/api/workshop` shows the traces of approved library one-shots only, and never a
// `dmOnly` field, the admin's idea, a call id or a monster's numbers.
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Campaign, GenerationInputs, GenerationOutcome, WorkshopData } from '@questpal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../create-app.js';
import type { Database } from '../db/database.js';
import { campaigns, campaignVersions, families, generationRuns } from '../db/schema.js';
import { testDatabase } from '../db/test-db.js';
import { FlagsService } from '../flags/flags.service.js';
import { AdminGenerationService } from './admin-generation.js';
import { GenerationService } from './generation.service.js';
import { publicStep } from './workshop.js';

const IDEA = 'A comet made of jelly lands on the fairground';
const inputs = (idea: string): GenerationInputs => ({
  themeId: 'pirates',
  length: 'one-shot',
  ageGroup: '9-10',
  tone: 'adventurous',
  partySize: 2,
  idea,
});

/** Every `dmOnly` string in the campaign: none may appear in the public response. */
function dmOnlyTexts(value: unknown, inside = false): string[] {
  if (typeof value === 'string') return inside && value.length > 3 ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((v) => dmOnlyTexts(v, inside));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => dmOnlyTexts(v, inside || k === 'dmOnly'));
  return [];
}

describe('GET /api/workshop', () => {
  let database: Database;
  let app: NestExpressApplication;
  let base: string;
  let approved: Campaign;
  let runId: string;

  async function generate(idea: string) {
    const out: GenerationOutcome = await app
      .get(GenerationService)
      .run(inputs(idea), { category: 'reserve' });
    if (out.status !== 'stored') throw new Error(`not stored: ${out.status}`);
    return out;
  }
  const workshop = async () => {
    const res = await fetch(`${base}/api/workshop`);
    return { res, text: await res.clone().text(), body: (await res.json()) as WorkshopData };
  };

  beforeAll(async () => {
    database = await testDatabase();
    app = await createApp(database, { logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    await app.get(FlagsService).set('generation_enabled', true);

    const one = await generate(IDEA);
    runId = one.runId;
    await app.get(AdminGenerationService).approve(one.campaignId, 'admin-user-id');
    const [v] = await database.db
      .select({ json: campaignVersions.json })
      .from(campaignVersions)
      .where(eq(campaignVersions.id, one.versionId));
    approved = v!.json as Campaign;
    // A draft stays off the page, and so does a family's campaign even once approved.
    await generate('A draft nobody approved yet');
    const family = await generate('A family campaign about a lost kite');
    await app.get(AdminGenerationService).approve(family.campaignId, 'admin-user-id');
    await database.db
      .insert(families)
      .values({ id: '00000000-0000-4000-8000-000000000001', name: 'Test family' });
    await database.db
      .update(campaigns)
      .set({ familyId: '00000000-0000-4000-8000-000000000001' })
      .where(eq(campaigns.id, family.campaignId));
  });
  afterAll(async () => {
    await app.close();
    await database.close();
  });

  it('is public and lists only approved library one-shots with their public summary and trace', async () => {
    const { res, body } = await workshop();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(body.campaigns).toHaveLength(1);
    const [c] = body.campaigns;
    const [run] = await database.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, runId));
    expect(c).toEqual({
      title: approved.meta.title,
      themeId: 'pirates',
      ageRange: approved.meta.ageRange,
      length: 'one-shot',
      tone: approved.meta.tone,
      summary: approved.meta.summary.public,
      approvedAt: approved.meta.approval!.approvedAt,
      costUsd: run!.costUsd,
      steps: run!.steps.map(publicStep),
    });
    // The trace: every step with its tokens, cost, latency and model, and the review's verdict.
    expect(c!.steps.map((s) => s.step).slice(0, 3)).toEqual(['gate', 'outline', 'expansion']);
    const review = c!.steps.find((s) => s.step === 'review');
    expect(review).toMatchObject({ status: 'ok', scores: { themeFit: expect.any(Number) } });
    expect(c!.steps.find((s) => s.step === 'outline')).toMatchObject({
      model: expect.any(String),
      outputTokens: expect.any(Number),
      costUsd: expect.any(Number),
      latencyMs: expect.any(Number),
    });
  });

  it('never returns a dmOnly field, the idea, a call id or the run and campaign ids', async () => {
    const { text } = await workshop();
    const secrets = dmOnlyTexts(approved, false);
    expect(secrets.length).toBeGreaterThan(0);
    for (const leak of [...secrets, 'dmOnly', IDEA, 'llmCallId', runId, 'lost kite'])
      expect(text).not.toContain(leak);
  });

  it("keeps only named fields, and drops a code fix's numbers, which are a monster's stats", () => {
    const step = publicStep({
      step: 'balance',
      status: 'ok',
      llmCallId: 'call-1',
      inputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      latencyMs: 12,
      fixes: [
        'monsters.0.hp 12→8',
        'replace /encounters/0/monsters/0',
        'chapters.1.lootBudget.gold',
      ],
      ...{ note: 'a field added to the trace later' },
    });
    expect(step).not.toHaveProperty('llmCallId');
    expect(step).not.toHaveProperty('note');
    expect(step.fixes).toEqual([
      'monsters.0.hp',
      'replace /encounters/0/monsters/0',
      'chapters.1.lootBudget.gold',
    ]);
  });

  // B06: the second database and app boot in hooks, not the test, so their cost isn't timed as the test.
  describe('with nothing approved', () => {
    let empty: Database;
    let other: NestExpressApplication;
    beforeAll(async () => {
      empty = await testDatabase();
      other = await createApp(empty, { logger: false });
      await other.listen(0, '127.0.0.1');
    });
    afterAll(async () => {
      await other?.close();
      await empty?.close();
    });

    it('an empty list', async () => {
      const res = await fetch(`${await other.getUrl()}/api/workshop`);
      expect(await res.json()).toEqual({ campaigns: [] });
    });
  });
});
