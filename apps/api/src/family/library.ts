// The family library (spec §4.4, F55): approved library campaigns plus the family's own drafts and
// approved campaigns, and starting a playthrough of one. FamilyGuard covers `/api/family/*`; the
// family id comes from it, and a campaign id from the URL is always matched with that family.
import {
  ConflictException,
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  Campaign,
  type LibraryCard,
  type LibraryView,
  type StartedPlaythrough,
} from '@questpal/shared';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, playthroughs } from '../db/schema.js';
import { PlayRepository } from '../play/play.repository.js';
import { FamilyId } from './family.js';

export const NOT_APPROVED = 'not_approved';

/** Library campaigns a family sees are approved; its own are drafts or approved (never archived). */
const visibleTo = (familyId: string) =>
  or(
    and(isNull(campaigns.familyId), eq(campaigns.status, 'approved')),
    and(eq(campaigns.familyId, familyId), inArray(campaigns.status, ['draft', 'approved'])),
  );

@Injectable()
export class LibraryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PlayRepository) private readonly play: PlayRepository,
  ) {}

  async list(familyId: string): Promise<LibraryView> {
    // One row per campaign: its newest version (the one a new playthrough would get), `meta` only.
    const rows = await this.db
      .selectDistinctOn([campaigns.id], {
        id: campaigns.id,
        familyId: campaigns.familyId,
        status: campaigns.status,
        createdAt: campaigns.createdAt,
        meta: sql<unknown>`${campaignVersions.json} -> 'meta'`,
      })
      .from(campaigns)
      .innerJoin(campaignVersions, eq(campaignVersions.campaignId, campaigns.id))
      .where(visibleTo(familyId))
      .orderBy(campaigns.id, desc(campaignVersions.version));
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const going = await this.db
      .select({
        id: playthroughs.id,
        campaignId: campaignVersions.campaignId,
        startedAt: playthroughs.createdAt,
      })
      .from(playthroughs)
      .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
      .where(and(eq(playthroughs.familyId, familyId), eq(playthroughs.status, 'active')))
      .orderBy(desc(playthroughs.createdAt));

    const cards: LibraryCard[] = [];
    for (const r of rows) {
      // Stored versions passed the schema; a row that no longer does is left out, not a 500.
      const meta = Campaign.shape.meta.safeParse(r.meta);
      if (!meta.success) continue;
      const mine = going.filter((p) => p.campaignId === r.id);
      cards.push({
        id: r.id,
        title: meta.data.title,
        themeId: meta.data.themeId,
        length: meta.data.length,
        ageRange: meta.data.ageRange,
        hook: meta.data.summary.public,
        source: r.familyId === null ? 'library' : 'family',
        status: r.status === 'draft' ? 'draft' : mine.length ? 'in-progress' : 'approved',
        playthroughs: mine.map((p) => ({ id: p.id, startedAt: p.startedAt.toISOString() })),
      });
    }
    return { campaigns: cards };
  }

  /** 404 for a campaign the family can't see, 409 `not_approved` for its own draft. */
  async start(familyId: string, campaignId: string): Promise<StartedPlaythrough> {
    const [c] = await this.db
      .select({ status: campaigns.status })
      .from(campaigns)
      .where(and(eq(campaigns.id, campaignId), visibleTo(familyId)));
    if (!c) throw new NotFoundException();
    if (c.status !== 'approved') throw new ConflictException({ error: NOT_APPROVED });
    const playthroughId = await this.play.begin(campaignId, familyId);
    // Archived or changed between the two reads: the repository checks again under its transaction.
    if (!playthroughId) throw new ConflictException({ error: NOT_APPROVED });
    return { playthroughId };
  }
}

@Controller('family/library')
export class LibraryController {
  constructor(@Inject(LibraryService) private readonly library: LibraryService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@FamilyId() familyId: string): Promise<LibraryView> {
    return this.library.list(familyId);
  }

  @Post(':id/start')
  @Header('Cache-Control', 'private, no-store')
  start(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StartedPlaythrough> {
    return this.library.start(familyId, id);
  }
}
