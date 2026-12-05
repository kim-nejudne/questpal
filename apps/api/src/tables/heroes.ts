// Hero creation at the table and the start of play (spec §4.5 steps 2–4, §5.1, F64). On a new
// playthrough each kid's device makes a hero for its seat (archetype card, name, look, the
// Sharpshooter's pet name, and which of the family's kids plays it); when every joined seat has one,
// a device starts the game (a solo player may bring the AI companion) and the DM opens Chapter 1.
// SPEC-QUESTION: DECISIONS 84 (who starts, what "seats are filled" means, the age group, the checks).
import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AGE_GROUPS,
  Campaign,
  COMPANION_FOR,
  heroCards,
  skinFor,
  ThemeId,
  type AgeGroupId,
  type CreateHero,
  type HeroOptions,
  type StartTable,
} from '@questpal/shared';
import { and, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaignVersions, gameState, heroes, kidProfiles, playthroughs, seats, tables } from '../db/schema.js'; // prettier-ignore
import { InputGuard } from '../guardrails/input-guard.js';
import { appendTableEvents, draftHeroIn, startGameIn, type Tx } from '../play/play.repository.js';
import { TableHub } from '../play/table-hub.js';
import { RoundService } from './rounds.js';
import type { SeatSession } from './tables.js';

export const GAME_STARTED = 'game_started';
export const HAS_HERO = 'has_hero';
export const KID_TAKEN = 'kid_taken';
export const HERO_WORDS = 'hero_words';
export const HEROES_UNFINISHED = 'heroes_unfinished';
export const NOT_SOLO = 'not_solo';
export const CHECK_UNAVAILABLE = 'check_unavailable';

/** Youngest first: the party plays at its youngest kid's age group (the DM's session block says so). */
const AGE_ORDER = Object.keys(AGE_GROUPS) as AgeGroupId[];

@Injectable()
export class HeroService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(TableHub) private readonly hub: TableHub,
    @Inject(RoundService) private readonly rounds: RoundService,
    @Inject(InputGuard) private readonly guard: InputGuard,
  ) {}

  /** The campaign's archetype cards (theme names) and the family's kids who have no hero yet. */
  async options(seat: SeatSession): Promise<HeroOptions> {
    const p = await this.playthroughOf(this.db, seat);
    const playing = this.db
      .select({ id: heroes.kidProfileId })
      .from(heroes)
      .where(and(eq(heroes.playthroughId, p.id), isNotNull(heroes.kidProfileId)));
    const kids = await this.db
      .select({
        id: kidProfiles.id,
        nickname: kidProfiles.nickname,
        avatarId: kidProfiles.avatarId,
      })
      .from(kidProfiles)
      .where(and(eq(kidProfiles.familyId, p.familyId), notInArray(kidProfiles.id, playing)))
      .orderBy(kidProfiles.createdAt);
    const { meta, archetypes } = Campaign.parse(p.json);
    const theme = ThemeId.safeParse(meta.themeId);
    return {
      skin: theme.success ? skinFor(theme.data) : 'fantasy',
      heroes: heroCards(archetypes),
      kids,
    };
  }

  /**
   * Makes the seat's hero before the game starts. Its words pass the input guard (§7.10 layers 1–2:
   * the code layer, then the classifier, as the demo's names do), since the name reaches the TV,
   * the DM and read-aloud; the kid is one of the seat's family's, playing no other hero here. The
   * table hears it.
   */
  async create(seat: SeatSession, body: CreateHero): Promise<void> {
    for (const field of ['name', 'look', 'petName'] as const) {
      const text = body[field];
      if (text === undefined) continue;
      // No strike: a hero's name is chosen once, before play (DECISIONS 55's rule for the demo).
      const g = await this.guard.check(text, { category: 'family', kind: 'name' });
      if (g.ok) continue;
      if (g.verdict) throw new HttpException({ error: HERO_WORDS, field }, 422);
      throw new ServiceUnavailableException({ error: CHECK_UNAVAILABLE }); // capped, paused or failed
    }
    await this.db.transaction(async (tx) => {
      const p = await this.playthroughOf(tx, seat, true);
      await this.refuseStarted(tx, p.id);
      const [mine] = await tx.select({ heroId: seats.heroId }).from(seats).where(eq(seats.id, seat.seatId)); // prettier-ignore
      if (!mine) throw new NotFoundException({ error: 'no_seat' });
      if (mine.heroId) throw new ConflictException({ error: HAS_HERO });
      if (body.kidProfileId) {
        const [kid] = await tx
          .select({ id: kidProfiles.id })
          .from(kidProfiles)
          .where(and(eq(kidProfiles.id, body.kidProfileId), eq(kidProfiles.familyId, p.familyId)));
        if (!kid) throw new NotFoundException({ error: 'no_kid' });
        const [busy] = await tx
          .select({ id: heroes.id })
          .from(heroes)
          .where(and(eq(heroes.playthroughId, p.id), eq(heroes.kidProfileId, kid.id)));
        if (busy) throw new ConflictException({ error: KID_TAKEN });
      }
      const h = await draftHeroIn(tx, p.id, {
        ...body,
        kidProfileId: body.kidProfileId ?? undefined,
        seatNo: seat.seatNo,
      });
      await tx.update(seats).set({ heroId: h.id }).where(eq(seats.id, seat.seatId));
      await appendTableEvents(tx, p.id, seat.tableId, [
        { type: 'hero_created', visibility: 'public', payload: { seatNo: seat.seatNo, heroId: h.id, name: h.name, archetype: h.archetype } }, // prettier-ignore
      ]);
    });
    this.hub.notify(seat.tableId);
  }

  /**
   * Starts the game once every joined seat has a hero (§4.5 step 4): the party in seat order, plus
   * the AI companion when one kid plays alone and asked for it. Then the DM opens Chapter 1.
   */
  async start(seat: SeatSession, body: StartTable): Promise<void> {
    await this.db.transaction(async (tx) => {
      const p = await this.playthroughOf(tx, seat, true);
      await this.refuseStarted(tx, p.id);
      const joined = await tx
        .select({ seatNo: seats.seatNo, heroId: seats.heroId })
        .from(seats)
        .where(eq(seats.tableId, seat.tableId))
        .orderBy(seats.seatNo);
      const mine = joined.find((s) => s.seatNo === seat.seatNo);
      if (!mine?.heroId) throw new ConflictException({ error: 'no_hero' });
      if (joined.some((s) => !s.heroId)) throw new ConflictException({ error: HEROES_UNFINISHED });
      const heroIds = joined.map((s) => s.heroId!);
      if (body.companion && heroIds.length !== 1) throw new ConflictException({ error: NOT_SOLO });
      const party = await tx
        .select({ archetype: heroes.archetype, age: kidProfiles.ageGroup })
        .from(heroes)
        .leftJoin(kidProfiles, eq(kidProfiles.id, heroes.kidProfileId))
        .where(inArray(heroes.id, heroIds));
      const ages = party.flatMap((h) => (h.age ? [AGE_ORDER.indexOf(h.age)] : []));
      // No kid profile at all (friends only): the gentlest group.
      const ageGroup = AGE_ORDER[ages.length ? Math.min(...ages) : 0]!;
      const companion = body.companion ? COMPANION_FOR[party[0]!.archetype] : undefined;
      await startGameIn(tx, p.id, ageGroup, heroIds, companion);
    });
    this.hub.notify(seat.tableId);
    void this.rounds.wake(seat.tableId); // every hero is seated: the DM opens Chapter 1
  }

  /** The seat's playthrough (locked for a write, the order join() and open() use), with its family. */
  private async playthroughOf(q: Db | Tx, seat: SeatSession, lock = false) {
    const query = q
      .select({ id: playthroughs.id, familyId: playthroughs.familyId, json: campaignVersions.json })
      .from(tables)
      .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
      .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
      .where(eq(tables.id, seat.tableId));
    const [p] = await (lock ? query.for('update', { of: playthroughs }) : query);
    // Tables are only ever opened for a family's playthrough (FamilyGuard).
    if (!p?.familyId) throw new NotFoundException({ error: 'no_table' });
    return { ...p, familyId: p.familyId };
  }

  private async refuseStarted(tx: Tx, playthroughId: string): Promise<void> {
    const [snap] = await tx
      .select({ id: gameState.playthroughId })
      .from(gameState)
      .where(eq(gameState.playthroughId, playthroughId));
    if (snap) throw new ConflictException({ error: GAME_STARTED });
  }
}
