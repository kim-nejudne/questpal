// `/api/family/transcripts` (spec §10.2, F76): the family's playthroughs with their sessions, recaps,
// transcripts and safety flags, and the export as Binder-template Markdown or JSON (1 a minute per
// family, §6). FamilyGuard's family scopes every query; a playthrough id from the URL is always
// matched together with it. Flags are codes only, never the blocked words (§7.10).
import {
  Controller,
  Get,
  Header,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Res,
} from '@nestjs/common';
import {
  EXPORT_EVERY_S,
  EXPORT_FORMATS,
  type Campaign,
  type ExportFormat,
  type PlaythroughTranscript,
  type TranscriptList,
  type TranscriptSummary,
} from '@questpal/shared';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { ServerResponse } from 'node:http';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  campaigns,
  campaignVersions,
  heroes,
  heroItems,
  kidProfiles,
  playthroughs,
  safetyFlags,
  sessionRecaps,
  tables,
  turns,
} from '../db/schema.js';
import type { TurnAction } from '../play/play.repository.js';
import { binderMarkdown } from './export.js';
import { FamilyId } from './family.js';

export const EXPORT_LIMIT = 'export_limit';

@Injectable()
export class TranscriptsService {
  // shortcut: kept in memory per API instance (one droplet container); a restart forgets it.
  private readonly lastExport = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  /** The family's playthroughs (or one of them), newest first, with their heroes as they stand. */
  private async summaries(familyId: string, id?: string): Promise<TranscriptSummary[]> {
    const rows = await this.db
      .select({
        id: playthroughs.id,
        campaignId: campaigns.id,
        title: campaigns.title,
        themeId: campaigns.themeId,
        status: playthroughs.status,
        startedAt: playthroughs.createdAt,
        json: campaignVersions.json,
      })
      .from(playthroughs)
      .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
      .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
      .where(and(eq(playthroughs.familyId, familyId), id ? eq(playthroughs.id, id) : undefined))
      .orderBy(desc(playthroughs.createdAt), asc(playthroughs.id));
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [party, items, sessions, flags] = await Promise.all([
      this.db
        .select({ hero: heroes, kid: kidProfiles.nickname })
        .from(heroes)
        .leftJoin(kidProfiles, eq(kidProfiles.id, heroes.kidProfileId))
        .where(inArray(heroes.playthroughId, ids))
        .orderBy(asc(heroes.isCompanion), asc(heroes.seatNo), asc(heroes.id)),
      this.db
        .select()
        .from(heroItems)
        .innerJoin(heroes, eq(heroes.id, heroItems.heroId))
        .where(inArray(heroes.playthroughId, ids))
        .orderBy(asc(heroItems.itemId)),
      this.db
        .select({ id: tables.playthroughId, n: count() })
        .from(tables)
        .where(inArray(tables.playthroughId, ids))
        .groupBy(tables.playthroughId),
      this.db
        .select({ id: safetyFlags.playthroughId, n: count() })
        .from(safetyFlags)
        .where(inArray(safetyFlags.playthroughId, ids))
        .groupBy(safetyFlags.playthroughId),
    ]);
    return rows.map((r) => {
      // Stored versions passed the campaign schema (F18); read only the names shown here.
      const c = r.json as Pick<Campaign, 'archetypes' | 'items'>;
      const className = (a: string) => c.archetypes?.find((x) => x.archetype === a)?.themedName ?? a; // prettier-ignore
      const itemName = (i: string) => c.items?.find((x) => x.id === i)?.name ?? i;
      return {
        id: r.id,
        campaignId: r.campaignId,
        title: r.title,
        themeId: r.themeId,
        status: r.status,
        startedAt: r.startedAt.toISOString(),
        heroes: party
          .filter((p) => p.hero.playthroughId === r.id)
          .map(({ hero: h, kid }) => ({
            id: h.id,
            name: h.name,
            className: className(h.archetype),
            kid,
            isCompanion: h.isCompanion,
            level: h.level,
            hpNow: h.hpNow,
            hpMax: h.hpMax,
            gold: h.gold,
            tokens: h.tokens,
            items: items
              .filter((i) => i.hero_items.heroId === h.id && i.hero_items.qty > 0)
              .map((i) => ({ name: itemName(i.hero_items.itemId), qty: i.hero_items.qty })),
          })),
        sessionCount: sessions.find((s) => s.id === r.id)?.n ?? 0,
        flagCount: flags.find((f) => f.id === r.id)?.n ?? 0,
      };
    });
  }

  async list(familyId: string): Promise<TranscriptList> {
    return { playthroughs: await this.summaries(familyId) };
  }

  /** One playthrough's sessions in order, each with its recap and transcript, and its flags. */
  async one(familyId: string, id: string): Promise<PlaythroughTranscript> {
    const [summary] = await this.summaries(familyId, id);
    if (!summary) throw new NotFoundException();
    const [sessions, recaps, rows, flags] = await Promise.all([
      this.db.select().from(tables).where(eq(tables.playthroughId, id)).orderBy(asc(tables.sessionNo)), // prettier-ignore
      this.db.select().from(sessionRecaps).where(eq(sessionRecaps.playthroughId, id)),
      this.db
        .select()
        .from(turns)
        .where(eq(turns.playthroughId, id))
        .orderBy(asc(turns.roundNo), asc(turns.createdAt), asc(turns.id)),
      this.db
        .select()
        .from(safetyFlags)
        .where(eq(safetyFlags.playthroughId, id))
        .orderBy(asc(safetyFlags.createdAt), asc(safetyFlags.id)),
    ]);
    const names = new Map(summary.heroes.map((h) => [h.id, h.name]));
    const heroName = (heroId: string | undefined) => (heroId && names.get(heroId)) || null;
    return {
      ...summary,
      // Family turns always belong to a table (a session); only demo turns have none.
      sessions: sessions.map((s) => {
        const recap = recaps.find((r) => r.sessionNo === s.sessionNo);
        return {
          sessionNo: s.sessionNo,
          startedAt: s.startedAt.toISOString(),
          endedAt: s.endedAt?.toISOString() ?? null,
          kidRecap: recap?.kidRecap ?? null,
          parentLog: recap?.parentLog ?? null,
          turns: rows
            .filter((t) => t.tableId === s.id)
            .map((t) => ({
              round: t.roundNo,
              actions: (t.actions as TurnAction[]).map((a) => ({
                hero: heroName(a.heroId) ?? 'A hero',
                text: a.text,
              })),
              narration: t.narration ?? '',
            })),
        };
      }),
      flags: flags.map((f) => ({
        kind: f.kind,
        verdict: f.verdict,
        hero: heroName(f.details?.heroId),
        at: f.createdAt.toISOString(),
      })),
    };
  }

  /** The file, at most once a minute per family (§6); the refused try doesn't restart the minute. */
  async export(familyId: string, id: string, format: ExportFormat) {
    const now = this.now();
    const last = this.lastExport.get(familyId);
    if (last !== undefined && now.getTime() - last < EXPORT_EVERY_S * 1000)
      throw new HttpException(
        { error: EXPORT_LIMIT, retryAfterS: Math.ceil((last + EXPORT_EVERY_S * 1000 - now.getTime()) / 1000) }, // prettier-ignore
        429,
      );
    // Taken before the read, so two requests at once can't both pass; given back if it fails.
    for (const [f, at] of this.lastExport)
      if (now.getTime() - at >= EXPORT_EVERY_S * 1000) this.lastExport.delete(f);
    this.lastExport.set(familyId, now.getTime());
    const t = await this.one(familyId, id).catch((e: unknown) => {
      if (last === undefined) this.lastExport.delete(familyId);
      else this.lastExport.set(familyId, last);
      throw e;
    });
    const slug = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'adventure'; // prettier-ignore
    const name = `questpal-${slug}-${now.toISOString().slice(0, 10)}.${format}`;
    return format === 'md'
      ? { name, type: 'text/markdown; charset=utf-8', body: binderMarkdown(t, now) }
      : { name, type: 'application/json; charset=utf-8', body: JSON.stringify(t, null, 2) };
  }
}

/** Under `/api/family`, so FamilyGuard resolves the family first. */
@Controller('family/transcripts')
export class TranscriptsController {
  constructor(@Inject(TranscriptsService) private readonly transcripts: TranscriptsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@FamilyId() familyId: string): Promise<TranscriptList> {
    return this.transcripts.list(familyId);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  one(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PlaythroughTranscript> {
    return this.transcripts.one(familyId, id);
  }

  @Get(':id/export/:format')
  @Header('Cache-Control', 'private, no-store')
  async export(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('format') format: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<string> {
    if (!(EXPORT_FORMATS as readonly string[]).includes(format)) throw new NotFoundException();
    const file = await this.transcripts.export(familyId, id, format as ExportFormat);
    res.setHeader('Content-Type', file.type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    return file.body;
  }
}
