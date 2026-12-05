// The approval screen's API (spec §4.4, §7.7, F73): a family's own generated campaign as a
// player-safe summary with its fit scores, its spoilers behind the parent PIN, part regeneration
// (H6) and Approve, which puts it in the family library. FamilyGuard covers `/api/family/*`; the
// family comes from it, and a campaign id from the URL is always matched with it. DECISIONS 93.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApproveCampaign,
  Campaign,
  GenerationInputs,
  isCampaignPart,
  RegeneratePart,
  VerifyPin,
  type CampaignSpoilers,
  type FamilyCampaignView,
  type FamilyGenerationStart,
} from '@questpal/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, generationRuns } from '../db/schema.js';
import { FamilyId, FamilyService, ParentId } from '../family/family.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { FamilyGenerationService, GENERATION_RUNNING } from './family-generation.js';
import { reviewSections } from './review.js';

class SpoilersBody extends zodDto(VerifyPin) {}
class PartBody extends zodDto(RegeneratePart) {}
class ApproveBody extends zodDto(ApproveCampaign) {}

export const NOT_DRAFT = 'not_draft';
/** The parent saw another version than the newest (a part was rewritten meanwhile). */
export const STALE_VERSION = 'stale_version';
export const UNKNOWN_PART = 'unknown_part';

@Injectable()
export class ApprovalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(FamilyService) private readonly family: FamilyService,
    @Inject(FamilyGenerationService) private readonly runs: FamilyGenerationService,
  ) {}

  /** The family's own draft or approved campaign at its newest version, with the run that made it. */
  private async newest(familyId: string, id: string) {
    const [row] = await this.db
      .select({
        status: campaigns.status,
        version: campaignVersions.version,
        json: campaignVersions.json,
        inputHash: campaignVersions.inputHash,
        runInputs: generationRuns.inputs,
        steps: generationRuns.steps,
      })
      .from(campaigns)
      .innerJoin(campaignVersions, eq(campaignVersions.campaignId, campaigns.id))
      .leftJoin(generationRuns, eq(generationRuns.campaignVersionId, campaignVersions.id))
      .where(
        and(
          eq(campaigns.id, id),
          eq(campaigns.familyId, familyId),
          inArray(campaigns.status, ['draft', 'approved']),
        ),
      )
      .orderBy(desc(campaignVersions.version))
      .limit(1);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return {
      ...row,
      status: row.status as 'draft' | 'approved',
      campaign: Campaign.parse(row.json),
      scores: row.steps?.findLast((s) => s.step === 'review')?.scores ?? null,
    };
  }

  async view(familyId: string, id: string): Promise<FamilyCampaignView> {
    const { status, version, campaign: c, scores } = await this.newest(familyId, id);
    return {
      id,
      status,
      version,
      title: c.meta.title,
      themeId: c.meta.themeId,
      length: c.meta.length,
      ageRange: c.meta.ageRange,
      tone: c.meta.tone,
      hook: c.meta.summary.public,
      chapters: c.chapters.length,
      scores,
    };
  }

  /** Every section with its `dmOnly` text: only after the PIN (with its lockout), never without one. */
  async spoilers(familyId: string, id: string, pin: string): Promise<CampaignSpoilers> {
    await this.family.verifyPin(familyId, pin);
    const { version, campaign } = await this.newest(familyId, id);
    const sections = Object.entries(reviewSections(campaign)).map(([key, value]) => ({
      key,
      value,
    }));
    return { version, sections };
  }

  /** Starts rewriting one part of the draft's newest version, in the background. */
  async part(familyId: string, id: string, body: RegeneratePart): Promise<FamilyGenerationStart> {
    const n = await this.newest(familyId, id);
    if (n.status !== 'draft') throw new ConflictException({ error: NOT_DRAFT });
    if (n.version !== body.version) throw new ConflictException({ error: STALE_VERSION });
    if (!isCampaignPart(body.part) || !Object.hasOwn(reviewSections(n.campaign), body.part))
      throw new BadRequestException({ error: UNKNOWN_PART });
    // Every family version is made by a run whose inputs passed the gate (L8 only stores after it).
    const inputs = GenerationInputs.safeParse(n.runInputs);
    if (!inputs.success) throw new ConflictException({ error: 'no_inputs' });
    const r = await this.runs.startPart(familyId, {
      campaignId: id,
      version: n.version,
      campaign: n.campaign,
      inputs: inputs.data,
      inputHash: n.inputHash,
      part: body.part,
      scores: n.scores,
    });
    if (r.status === 'busy')
      throw new ConflictException({ error: GENERATION_RUNNING, runId: r.runId });
    return r;
  }

  /** Approves the version the parent saw: the campaign joins the family library, ready to play. */
  async approve(familyId: string, id: string, version: number, parentId: string) {
    return this.db.transaction(async (tx) => {
      const [c] = await tx
        .select({ status: campaigns.status })
        .from(campaigns)
        .where(and(eq(campaigns.id, id), eq(campaigns.familyId, familyId)))
        .for('update');
      if (!c || c.status === 'archived') throw new NotFoundException({ error: 'not_found' });
      if (c.status !== 'draft') throw new ConflictException({ error: NOT_DRAFT });
      const [v] = await tx
        .select({
          id: campaignVersions.id,
          version: campaignVersions.version,
          json: campaignVersions.json,
        }) // prettier-ignore
        .from(campaignVersions)
        .where(eq(campaignVersions.campaignId, id))
        .orderBy(desc(campaignVersions.version))
        .limit(1);
      if (!v || v.version !== version) throw new ConflictException({ error: STALE_VERSION });
      const at = this.now();
      const campaign = Campaign.parse(v.json);
      // A role in the JSON, not a person (as the admin's, DECISIONS 71); the column holds the user.
      const json: Campaign = {
        ...campaign,
        meta: {
          ...campaign.meta,
          approval: { approvedBy: 'parent', approvedAt: at.toISOString() },
        },
      };
      await tx
        .update(campaignVersions)
        .set({ json, approvedBy: parentId, approvedAt: at })
        .where(eq(campaignVersions.id, v.id));
      await tx.update(campaigns).set({ status: 'approved' }).where(eq(campaigns.id, id));
      return { status: 'approved' as const, version };
    });
  }
}

@Controller('family/campaigns')
export class ApprovalController {
  constructor(@Inject(ApprovalService) private readonly approval: ApprovalService) {}

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  view(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<FamilyCampaignView> {
    return this.approval.view(familyId, id);
  }

  /** 200 with the sections; 409 `no_pin`, 403 `wrong_pin`, 429 `pin_locked` as the PIN check. */
  @Post(':id/spoilers')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  spoilers(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SpoilersBody,
  ): Promise<CampaignSpoilers> {
    return this.approval.spoilers(familyId, id, body.pin);
  }

  @Post(':id/parts')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  part(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PartBody,
  ): Promise<FamilyGenerationStart> {
    return this.approval.part(familyId, id, body);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  approve(
    @FamilyId() familyId: string,
    @ParentId() parentId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ApproveBody,
  ) {
    return this.approval.approve(familyId, id, body.version, parentId);
  }
}
