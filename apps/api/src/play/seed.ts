import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Campaign, validateCampaign } from '@questpal/shared';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { campaigns, campaignVersions } from '../db/schema.js';

/**
 * Adds a library campaign (no family, approved) and its version, keyed by `meta.id` and
 * `meta.version`; running it again changes nothing. Returns the version id.
 */
export async function seedLibraryCampaign(db: Db, json: unknown): Promise<string> {
  const campaign = Campaign.parse(json);
  const issues = validateCampaign(campaign);
  if (issues.length) throw new Error(`${campaign.meta.id} has ${issues.length} validation issues`);
  return db.transaction(async (tx) => {
    await tx
      .insert(campaigns)
      .values({
        slug: campaign.meta.id,
        title: campaign.meta.title,
        themeId: campaign.meta.themeId,
        status: 'approved',
      })
      .onConflictDoNothing({ target: campaigns.slug });
    const [c] = await tx
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(eq(campaigns.slug, campaign.meta.id));
    await tx
      .insert(campaignVersions)
      .values({ campaignId: c!.id, version: campaign.meta.version, json: campaign })
      .onConflictDoNothing();
    const [v] = await tx
      .select({ id: campaignVersions.id })
      .from(campaignVersions)
      .where(
        and(
          eq(campaignVersions.campaignId, c!.id),
          eq(campaignVersions.version, campaign.meta.version),
        ),
      );
    return v!.id;
  });
}

// From src/play and dist/play alike. Only PGlite (dev and tests) seeds it; production never does.
const TEST_ONESHOT = new URL(
  '../../../../packages/shared/fixtures/test-oneshot.json',
  import.meta.url,
);

/** The scripted test one-shot (not for visitors) as a library campaign. */
export const seedTestOneShot = (db: Db): Promise<string> =>
  seedLibraryCampaign(db, JSON.parse(readFileSync(TEST_ONESHOT, 'utf8')));

const require = createRequire(import.meta.url);

/** Library content, as `@questpal/shared` exports; the fantasy one-shot first. */
const LIBRARY_CONTENT = [
  'content/oneshots/fantasy.json',
  'fixtures/dragonfall-keep.json',
  'content/oneshots/scifi.json',
  'content/oneshots/pirates.json',
];

/**
 * The library content every database gets at start-up (Postgres and PGlite alike): the fantasy
 * demo one-shot (F31, DECISIONS 109), Dragonfall Keep (F56) and the generated sci-fi and pirates
 * demo one-shots Kim approved and exported (F52, DECISIONS 126). Idempotent, so every start runs
 * it; a new `meta.version` adds a version. Returns the version ids in `LIBRARY_CONTENT` order.
 */
export async function seedLibraryContent(db: Db): Promise<string[]> {
  const ids: string[] = [];
  for (const file of LIBRARY_CONTENT) {
    const path = require.resolve(`@questpal/shared/${file}`);
    ids.push(await seedLibraryCampaign(db, JSON.parse(readFileSync(path, 'utf8'))));
  }
  return ids;
}
