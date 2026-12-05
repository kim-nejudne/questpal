// Hard delete (spec §6 "Deletion", §10.2, F76) of a family, a kid, a campaign or a playthrough. The
// foreign keys cascade through heroes (and their items), tables, seats, events, turns, game state,
// recaps, memory facts (their vectors are columns of the row) and safety flags; this adds what the
// keys don't reach: DM tool arguments on `llm_calls` (model text; the numbers stay for the caps and
// the rollups), a campaign's generation runs, and a family's parent accounts. Each delete is one
// transaction behind the PIN (when set), scoped by FamilyGuard's family. DECISIONS 96.
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Header,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import { DeleteFamilyData } from '@questpal/shared';
import { and, eq, inArray, isNotNull, ne, or, type SQL } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  campaigns,
  campaignVersions,
  families,
  familyMembers,
  generationRuns,
  heroes,
  kidProfiles,
  llmCalls,
  playthroughs,
  tables,
  turns,
  user,
} from '../db/schema.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { FamilyId, FamilyService } from './family.js';

export const TABLE_OPEN = 'table_open';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

@Injectable()
export class DeleteService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(FamilyService) private readonly family: FamilyService,
  ) {}

  /**
   * Locks the playthroughs (so no table can open on them until this commits: a new table's key
   * check waits on the lock), refuses while one has a table still open (its devices and in-memory
   * round would outlive it; End session first), and clears their DM calls' tool arguments.
   */
  private async release(tx: Tx, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await tx.select({ id: playthroughs.id }).from(playthroughs).where(inArray(playthroughs.id, ids)).for('update'); // prettier-ignore
    const [open] = await tx
      .select({ id: tables.id })
      .from(tables)
      .where(and(inArray(tables.playthroughId, ids), ne(tables.status, 'ended')))
      .limit(1);
    if (open) throw new ConflictException({ error: TABLE_OPEN });
    await tx
      .update(llmCalls)
      .set({ toolCalls: null })
      .where(
        and(
          isNotNull(llmCalls.toolCalls),
          inArray(llmCalls.turnId, tx.select({ id: turns.id }).from(turns).where(inArray(turns.playthroughId, ids))), // prettier-ignore
        ),
      );
  }

  private async ids(tx: Tx, where: SQL | undefined): Promise<string[]> {
    return (await tx.select({ id: playthroughs.id }).from(playthroughs).where(where)).map((r) => r.id); // prettier-ignore
  }

  async playthrough(familyId: string, id: string, pin?: string): Promise<void> {
    await this.family.grownUp(familyId, pin);
    await this.db.transaction(async (tx) => {
      const ids = await this.ids(tx, and(eq(playthroughs.id, id), eq(playthroughs.familyId, familyId))); // prettier-ignore
      if (ids.length === 0) throw new NotFoundException();
      await this.release(tx, ids);
      await tx.delete(playthroughs).where(inArray(playthroughs.id, ids));
    });
  }

  /**
   * A kid's words are in every playthrough their hero played (actions, narration, recaps, facts),
   * so those go whole, for the whole table, before the profile (§6's cascade for a kid).
   */
  async kid(familyId: string, id: string, pin?: string): Promise<void> {
    await this.family.grownUp(familyId, pin);
    await this.db.transaction(async (tx) => {
      const [kid] = await tx
        .select({ id: kidProfiles.id })
        .from(kidProfiles)
        .where(and(eq(kidProfiles.id, id), eq(kidProfiles.familyId, familyId)))
        .for('update');
      if (!kid) throw new NotFoundException();
      const played = tx.select({ id: heroes.playthroughId }).from(heroes).where(eq(heroes.kidProfileId, id)); // prettier-ignore
      const ids = await this.ids(tx, and(eq(playthroughs.familyId, familyId), inArray(playthroughs.id, played))); // prettier-ignore
      await this.release(tx, ids);
      if (ids.length) await tx.delete(playthroughs).where(inArray(playthroughs.id, ids));
      await tx.delete(kidProfiles).where(eq(kidProfiles.id, id));
    });
  }

  /** Only the family's own campaigns (a library one is 404); with every playthrough of it and its runs. */
  async campaign(familyId: string, id: string, pin?: string): Promise<void> {
    await this.family.grownUp(familyId, pin);
    await this.db.transaction(async (tx) => {
      const [c] = await tx
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(and(eq(campaigns.id, id), eq(campaigns.familyId, familyId)))
        .for('update');
      if (!c) throw new NotFoundException();
      const versions = tx.select({ id: campaignVersions.id }).from(campaignVersions).where(eq(campaignVersions.campaignId, id)); // prettier-ignore
      await this.release(tx, await this.ids(tx, inArray(playthroughs.campaignVersionId, versions)));
      // The runs hold the parent's idea and the drafts; the version key would only null them.
      await tx.delete(generationRuns).where(and(eq(generationRuns.familyId, familyId), inArray(generationRuns.campaignVersionId, versions))); // prettier-ignore
      await tx.delete(campaigns).where(eq(campaigns.id, id));
    });
  }

  /** Everything of the family, and its parents' accounts (their sessions go with them). */
  async everything(familyId: string, pin?: string): Promise<void> {
    await this.family.grownUp(familyId, pin);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: families.id }).from(families).where(eq(families.id, familyId)).for('update'); // prettier-ignore
      // Its own campaigns are only ever played by it (the library shows them to it alone); named
      // anyway so their DM calls lose their text before the campaign's cascade takes them.
      const own = tx.select({ id: campaignVersions.id }).from(campaignVersions).innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId)).where(eq(campaigns.familyId, familyId)); // prettier-ignore
      await this.release(tx, await this.ids(tx, or(eq(playthroughs.familyId, familyId), inArray(playthroughs.campaignVersionId, own)))); // prettier-ignore
      const parents = tx.select({ id: familyMembers.userId }).from(familyMembers).where(eq(familyMembers.familyId, familyId)); // prettier-ignore
      // Parents only: an admin never belongs to a family, but never delete one by accident.
      await tx.delete(user).where(and(inArray(user.id, parents), eq(user.role, 'parent')));
      await tx.delete(families).where(eq(families.id, familyId));
    });
  }
}

class DeleteBody extends zodDto(DeleteFamilyData) {}

/** Under `/api/family`, so FamilyGuard resolves the family (and checks our Origin) first. */
@Controller('family')
export class DeleteController {
  constructor(@Inject(DeleteService) private readonly deletes: DeleteService) {}

  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  family(@FamilyId() familyId: string, @Body() body: DeleteBody): Promise<void> {
    return this.deletes.everything(familyId, body.pin);
  }

  @Delete('kids/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  kid(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeleteBody,
  ): Promise<void> {
    return this.deletes.kid(familyId, id, body.pin);
  }

  @Delete('campaigns/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  campaign(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeleteBody,
  ): Promise<void> {
    return this.deletes.campaign(familyId, id, body.pin);
  }

  @Delete('playthroughs/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  playthrough(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeleteBody,
  ): Promise<void> {
    return this.deletes.playthrough(familyId, id, body.pin);
  }
}
