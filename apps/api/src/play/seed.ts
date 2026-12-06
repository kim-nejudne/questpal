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

/**
 * The hand-written library content every database gets at start-up (Postgres and PGlite alike):
 * the fantasy demo one-shot (F31, DECISIONS 109). Idempotent, so every start runs it; a new `meta.version` adds a version.
 */
export const seedLibraryContent = (db: Db): Promise<string> =>
  seedLibraryCampaign(
    db,
    JSON.parse(
      readFileSync(require.resolve('@questpal/shared/content/oneshots/fantasy.json'), 'utf8'),
    ),
  );
