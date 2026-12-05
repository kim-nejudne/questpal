// Playthroughs and their event log (spec §6). Every state change goes through the rules engine here:
// one transaction locks the snapshot, applies the command, appends the events, rewrites the snapshot
// and the hero rows. The log replays to the same state (rebuild), so the snapshot is only a cache.
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { TableHub } from './table-hub.js';
import {
  apply,
  fixedRng,
  newGame,
  newHero,
  startLocationId,
  type ApplyResult,
  type Command,
  type GameEvent,
  type GameState,
  type HeroState,
  type NewHero,
  type Rng,
} from '@questpal/rules';
import {
  Campaign,
  eventVisibility,
  TABLE_EVENT_RULES,
  type AgeGroupId,
  type ArchetypeId,
  type TurnChoice,
  type Visibility,
} from '@questpal/shared';
import { and, asc, desc, eq, gt, inArray, isNull, max, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  campaigns,
  campaignVersions,
  events,
  gameState,
  heroes,
  heroItems,
  playthroughs,
  turns,
} from '../db/schema.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type NewPlayHero = {
  name: string;
  archetype: ArchetypeId;
  isCompanion?: boolean;
  /** A caller resolves it within the session's family first: the foreign key only proves it exists. */
  kidProfileId?: string;
  look?: string;
  petName?: string;
};

export type StartPlaythrough = {
  campaignVersionId: string;
  ageGroup: AgeGroupId;
  heroes: NewPlayHero[]; // in party order
  familyId?: string;
  guestSessionId?: string;
};

/** The two DM-only event types rebuild() replays; everything else in the log is the engine's output. */
type StartedPayload = { ageGroup: AgeGroupId; heroes: NewHero[] };
type CommandPayload = { command: Command; dice: number[] };

/** Commands only a player's device sends (§7.5 device actions); the DM's tools never do. */
const DEVICE_COMMANDS = new Set<Command['type']>(['roll', 'resolve_check', 'spend_token', 'drink_potion', 'arm_shield_up', 'choose_level_up']); // prettier-ignore

/** A player's action as the transcript keeps it. */
export type TurnAction = { heroId: string; text: string };

export type Applied = ApplyResult & { eventSeq?: number };

// The campaign lives in campaign_versions, so the snapshot leaves it out (JSON drops `undefined`).
const snapshot = (s: GameState) => ({ ...s, campaign: undefined });

const heroColumns = (h: HeroState) => ({
  name: h.name,
  archetype: h.archetype,
  level: h.level,
  stats: h.stats,
  hpMax: h.hpMax,
  hpNow: h.hp,
  defense: h.defense,
  gold: h.gold,
  tokens: h.tokens,
  moveUses: h.moves,
  knockedOut: h.hp === 0,
});

@Injectable()
export class PlayRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(TableHub) private readonly hub: TableHub,
  ) {}

  /**
   * Starts a playthrough of a campaign version (and freezes it, H7). Returns the playthrough id.
   * Hero names, looks and pet names must already have passed the controller's Zod limits and the
   * input classifier's code layer (§6). Callers resolve playthrough ids from the session or seat.
   */
  create(input: StartPlaythrough): Promise<string> {
    return this.db.transaction(async (tx) => {
      const version = await freeze(tx, input.campaignVersionId, input.familyId);
      if (!version) throw new Error('campaign not available');
      const setup: StartedPayload = {
        ageGroup: input.ageGroup,
        heroes: input.heroes.map((h) => ({
          id: randomUUID(),
          name: h.name,
          archetype: h.archetype,
        })),
      };
      const state = newGame(Campaign.parse(version.json), setup);

      const [row] = await tx
        .insert(playthroughs)
        .values({
          campaignVersionId: input.campaignVersionId,
          familyId: input.familyId ?? null,
          guestSessionId: input.guestSessionId ?? null,
          chapterId: state.chapterId,
          locationId: state.locationId,
        })
        .returning({ id: playthroughs.id });
      const playthroughId = row!.id;
      await tx.insert(heroes).values(
        state.heroes.map((h, i) => ({
          ...heroColumns(h),
          id: h.id,
          playthroughId,
          kidProfileId: input.heroes[i]!.kidProfileId ?? null,
          isCompanion: input.heroes[i]!.isCompanion ?? false,
          look: input.heroes[i]!.look ?? null,
          petName: input.heroes[i]!.petName ?? null,
        })),
      );
      await writeItems(tx, state.heroes);
      await tx
        .insert(events)
        .values({ playthroughId, seq: 1, type: 'game_started', payload: setup, visibility: 'dm' });
      await tx.insert(gameState).values({ playthroughId, state: snapshot(state), eventSeq: 1 });
      return playthroughId;
    });
  }

  /**
   * A family starts a playthrough of a campaign's newest version before anyone has a hero (§4.4,
   * F55): it freezes that version and records the playthrough's starting place. Heroes, the
   * `game_started` event and the snapshot come when the table fills its seats (§4.5): until then
   * load() throws for it, and the seating feature must write them. Returns null
   * when the campaign is not the library's or this family's, or is not approved.
   */
  begin(campaignId: string, familyId: string): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const [newest] = await tx
        .select({ id: campaignVersions.id })
        .from(campaignVersions)
        .where(eq(campaignVersions.campaignId, campaignId))
        .orderBy(desc(campaignVersions.version))
        .limit(1);
      if (!newest) return null;
      const version = await freeze(tx, newest.id, familyId);
      if (!version) return null;
      // A start nobody has sat down to yet is reused, so repeated taps don't pile up empty playthroughs.
      const [unseated] = await tx
        .select({ id: playthroughs.id })
        .from(playthroughs)
        .leftJoin(gameState, eq(gameState.playthroughId, playthroughs.id))
        .where(
          and(
            eq(playthroughs.familyId, familyId),
            eq(playthroughs.campaignVersionId, newest.id),
            eq(playthroughs.status, 'active'),
            isNull(gameState.playthroughId),
          ),
        )
        .limit(1);
      if (unseated) return unseated.id;
      const campaign = Campaign.parse(version.json);
      const first = [...campaign.chapters].sort((a, b) => a.number - b.number)[0]!;
      const [row] = await tx
        .insert(playthroughs)
        .values({
          campaignVersionId: newest.id,
          familyId,
          chapterId: first.id,
          locationId: startLocationId(campaign),
        })
        .returning({ id: playthroughs.id });
      return row!.id;
    });
  }

  /** The playthrough's current state and the seq of the last event it includes. */
  async load(playthroughId: string): Promise<{ state: GameState; eventSeq: number }> {
    return loadIn(this.db, playthroughId, false);
  }

  /**
   * Applies one command through the rules engine. A rejection writes nothing. Otherwise, in one
   * transaction: a DM-only `command` event (with the dice rolled, for rebuild), then the engine's
   * events at the next seqs, the new snapshot, the hero rows and the playthrough's place.
   */
  async apply(
    playthroughId: string,
    command: Command,
    rng: Rng,
    opts: { tableId?: string } = {},
  ): Promise<Applied> {
    const applied = await this.db.transaction(async (tx) => {
      const next = await lockLog(tx, playthroughId);
      const { state } = await loadIn(tx, playthroughId, true);
      const dice: number[] = [];
      const result = apply(state, command, (sides) => {
        const value = rng(sides);
        dice.push(value);
        return value;
      });
      if ('rejected' in result) return result;

      const payload: CommandPayload = { command, dice };
      const rows = [
        { type: 'command', payload, visibility: 'dm' as const },
        ...result.events.map((e) => ({ type: e.type, payload: e, visibility: eventVisibility(e) })),
      ];
      const last = next + rows.length - 1;
      await tx.insert(events).values(
        rows.map((r, i) => ({
          ...r,
          playthroughId,
          tableId: opts.tableId ?? null,
          seq: next + i,
        })),
      );
      await tx
        .update(gameState)
        .set({ state: snapshot(result.state), eventSeq: last })
        .where(eq(gameState.playthroughId, playthroughId));
      for (const h of result.state.heroes)
        await tx.update(heroes).set(heroColumns(h)).where(eq(heroes.id, h.id));
      await writeItems(tx, result.state.heroes);
      await tx
        .update(playthroughs)
        .set({
          chapterId: result.state.chapterId,
          locationId: result.state.locationId,
          status: result.state.finished ? 'finished' : 'active',
        })
        .where(eq(playthroughs.id, playthroughId));
      return { ...result, eventSeq: last };
    });
    if (opts.tableId && !('rejected' in applied)) this.hub.notify(opts.tableId);
    return applied;
  }

  /**
   * The rolling summary and the turns it does not cover yet, oldest first: what each round's
   * players did and the narration they saw (§7.12).
   */
  async history(playthroughId: string): Promise<{
    summary: string | null;
    /** How many of the playthrough's first turns the summary covers. */
    folded: number;
    rounds: { actions: TurnAction[]; narration: string }[];
  }> {
    const [p] = await this.db
      .select({ summary: playthroughs.rollingSummary, folded: playthroughs.summarizedTurns })
      .from(playthroughs)
      .where(eq(playthroughs.id, playthroughId));
    if (!p) throw new Error('unknown playthrough');
    const rows = await this.db
      .select({ actions: turns.actions, narration: turns.narration })
      .from(turns)
      .where(eq(turns.playthroughId, playthroughId))
      .orderBy(asc(turns.roundNo), asc(turns.createdAt), asc(turns.id)) // a total order for offset
      .offset(p.folded);
    return {
      summary: p.summary,
      folded: p.folded,
      rounds: rows.map((r) => ({
        actions: r.actions as TurnAction[],
        narration: r.narration ?? '',
      })),
    };
  }

  /**
   * Stores a summary that now also covers the next `count` turns. Only if nothing was folded since
   * `history()` returned `folded: from`, so a fold never runs twice; returns whether it stored.
   */
  async saveSummary(
    playthroughId: string,
    summary: string,
    from: number,
    count: number,
  ): Promise<boolean> {
    const rows = await this.db
      .update(playthroughs)
      .set({ rollingSummary: summary, summarizedTurns: from + count })
      .where(and(eq(playthroughs.id, playthroughId), eq(playthroughs.summarizedTurns, from)))
      .returning({ id: playthroughs.id });
    return rows.length === 1;
  }

  /**
   * What the players' devices did since the last DM turn began (rolls and their checks), as the
   * engine recorded them: the events of device commands after the newest `begin_round`.
   */
  async deviceEvents(playthroughId: string): Promise<GameEvent[]> {
    const [last] = await this.db
      .select({ seq: max(events.seq) })
      .from(events)
      .where(
        and(
          eq(events.playthroughId, playthroughId),
          eq(events.type, 'command'),
          sql`${events.payload}->'command'->>'type' = 'begin_round'`,
        ),
      );
    const rows = await this.db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.playthroughId, playthroughId), gt(events.seq, last?.seq ?? 0)))
      .orderBy(asc(events.seq));
    let device = false;
    return rows.flatMap((r) => {
      if (Object.hasOwn(TABLE_EVENT_RULES, r.type)) return []; // a join or seat change, not the engine's
      if (r.type !== 'command') return device ? [r.payload as GameEvent] : [];
      device = DEVICE_COMMANDS.has((r.payload as CommandPayload).command.type);
      return [];
    });
  }

  /**
   * One transcript row (spec §6 `turns`). A table turn's reply also becomes the table's log row
   * (`dm_reply`, F61), in the same transaction, so a device's reload replays the story. Only for a
   * reply that passed the output check or is our own line: the devices reveal and speak it.
   */
  async insertTurn(
    row: typeof turns.$inferInsert,
    reply?: { tableId: string; text: string; choices: TurnChoice[] },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(turns).values(row);
      if (reply)
        await appendTableEvents(tx, row.playthroughId, reply.tableId, [
          { type: 'dm_reply', visibility: 'public', payload: { text: reply.text, choices: reply.choices } }, // prettier-ignore
        ]);
    });
    if (reply) this.hub.notify(reply.tableId);
  }

  /** Replays the log from `game_started` with the recorded dice: the state the snapshot must equal. */
  async rebuild(playthroughId: string): Promise<GameState> {
    return this.db.transaction(async (tx) => {
      const campaign = await campaignOf(tx, playthroughId);
      const log = await tx
        .select({ type: events.type, payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.playthroughId, playthroughId),
            inArray(events.type, ['game_started', 'command']),
          ),
        )
        .orderBy(asc(events.seq));
      const [start, ...commands] = log;
      if (start?.type !== 'game_started') throw new Error('event log has no game_started');
      let state = newGame(campaign, start.payload as StartedPayload);
      for (const row of commands) {
        const { command, dice } = row.payload as CommandPayload;
        const result = apply(state, command, fixedRng(...dice));
        if ('rejected' in result) throw new Error(`replay rejected: ${result.rejected}`);
        state = result.state;
      }
      return state;
    });
  }
}

/**
 * Locks the playthrough's row for the rest of the transaction and returns its log's next seq. Every
 * append to a playthrough's log takes it first, so appends queue: seqs, and the global ids SSE replay
 * reads by (`id > Last-Event-ID`), follow commit order, and a stream never skips a later-committing row.
 */
async function lockLog(tx: Tx, playthroughId: string): Promise<number> {
  const [p] = await tx
    .select({ id: playthroughs.id })
    .from(playthroughs)
    .where(eq(playthroughs.id, playthroughId))
    .for('update');
  if (!p) throw new Error('unknown playthrough');
  const [row] = await tx
    .select({ seq: max(events.seq) })
    .from(events)
    .where(eq(events.playthroughId, playthroughId));
  return (row?.seq ?? 0) + 1;
}

/** A table's own log row (F57): its type is in the projection's TABLE_EVENT_RULES. */
export type TableEventRow = {
  type: string;
  payload: Record<string, unknown>;
  visibility: Visibility;
};

/**
 * Appends table rows (a join, a removed seat, the session's end) to the playthrough's log inside the
 * caller's transaction, under lockLog. The caller wakes the table's streams after it commits.
 */
export async function appendTableEvents(
  tx: Tx,
  playthroughId: string,
  tableId: string,
  rows: TableEventRow[],
): Promise<void> {
  const next = await lockLog(tx, playthroughId);
  await tx.insert(events).values(
    rows.map((r, i) => ({
      type: r.type,
      payload: { type: r.type, ...r.payload },
      visibility: r.visibility,
      playthroughId,
      tableId,
      seq: next + i,
    })),
  );
}

/**
 * A kid's hero for a table seat before the game exists (§4.5, F64): its row, built by the engine
 * from the campaign's archetype; the name defaults to the archetype's themed name. The caller holds
 * the playthrough's lock, has checked there is no snapshot yet, and resolved the kid in the family.
 */
export async function draftHeroIn(
  tx: Tx,
  playthroughId: string,
  hero: Omit<NewPlayHero, 'name' | 'isCompanion'> & { name?: string; seatNo: number },
): Promise<HeroState> {
  const campaign = await campaignOf(tx, playthroughId);
  const themed = campaign.archetypes.find((a) => a.archetype === hero.archetype)?.themedName;
  const h = newHero(campaign, { id: randomUUID(), name: hero.name ?? themed ?? hero.archetype, archetype: hero.archetype }); // prettier-ignore
  await tx.insert(heroes).values({
    ...heroColumns(h),
    id: h.id,
    playthroughId,
    kidProfileId: hero.kidProfileId ?? null,
    look: hero.look ?? null,
    petName: hero.petName ?? null,
    seatNo: hero.seatNo,
  });
  return h;
}

/**
 * Starts a table's game from its drafted heroes (F64), in party order, plus the solo player's AI
 * companion (by its themed name): the companion's row, every hero's gear, `game_started` at the
 * log's next seq and the snapshot. Other drafts (a seat left unjoined, or an earlier session's) are
 * deleted. The caller has checked
 * there is no snapshot yet.
 */
export async function startGameIn(
  tx: Tx,
  playthroughId: string,
  ageGroup: AgeGroupId,
  heroIds: string[],
  companion?: ArchetypeId,
): Promise<void> {
  const seq = await lockLog(tx, playthroughId);
  const campaign = await campaignOf(tx, playthroughId);
  const rows = await tx
    .select({ id: heroes.id, name: heroes.name, archetype: heroes.archetype })
    .from(heroes)
    .where(eq(heroes.playthroughId, playthroughId));
  const party: NewHero[] = heroIds.map((id) => {
    const h = rows.find((r) => r.id === id);
    if (!h) throw new Error('unknown hero');
    return h;
  });
  await tx.delete(heroes).where(and(eq(heroes.playthroughId, playthroughId), notInArray(heroes.id, heroIds))); // prettier-ignore
  if (companion) {
    const themed = campaign.archetypes.find((a) => a.archetype === companion)?.themedName ?? companion; // prettier-ignore
    // The DM and the spotlight tell heroes apart by name: a kid's own "Knight" keeps theirs.
    const name = party.some((h) => h.name === themed) ? `${themed} Friend` : themed;
    const h = newHero(campaign, { id: randomUUID(), name, archetype: companion });
    await tx
      .insert(heroes)
      .values({ ...heroColumns(h), id: h.id, playthroughId, isCompanion: true });
    party.push({ id: h.id, name, archetype: companion });
  }
  const setup: StartedPayload = { ageGroup, heroes: party };
  const state = newGame(campaign, setup);
  await writeItems(tx, state.heroes);
  await tx.insert(events).values({ playthroughId, seq, type: 'game_started', payload: setup, visibility: 'dm' }); // prettier-ignore
  await tx.insert(gameState).values({ playthroughId, state: snapshot(state), eventSeq: seq });
}

/**
 * Freezes a campaign version for a new playthrough (H7) and returns its JSON, or null when it can't
 * be played: only an approved campaign from the library or the playthrough's own family can.
 */
async function freeze(tx: Tx, versionId: string, familyId: string | undefined) {
  // FOR SHARE: an archive or approval (FOR UPDATE) waits for this start, or this start for it.
  const [owner] = await tx
    .select({ familyId: campaigns.familyId, status: campaigns.status })
    .from(campaignVersions)
    .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
    .where(eq(campaignVersions.id, versionId))
    .for('share');
  if (
    !owner ||
    owner.status !== 'approved' ||
    (owner.familyId !== null && owner.familyId !== familyId)
  )
    return null;
  const [version] = await tx
    .update(campaignVersions)
    .set({ frozen: true })
    .where(eq(campaignVersions.id, versionId))
    .returning({ json: campaignVersions.json });
  return version ?? null;
}

async function campaignOf(q: Db | Tx, playthroughId: string): Promise<Campaign> {
  const [row] = await q
    .select({ json: campaignVersions.json })
    .from(playthroughs)
    .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
    .where(eq(playthroughs.id, playthroughId));
  if (!row) throw new Error('unknown playthrough');
  // shortcut: parses the frozen campaign on every load; cache by version id if turns get slow.
  return Campaign.parse(row.json);
}

async function loadIn(
  q: Db | Tx,
  playthroughId: string,
  lock: boolean,
): Promise<{ state: GameState; eventSeq: number }> {
  const query = q.select().from(gameState).where(eq(gameState.playthroughId, playthroughId));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new Error('unknown playthrough');
  const campaign = await campaignOf(q, playthroughId);
  // Trusted: only apply() writes it, from the engine's own state. rebuild() is the cross-check.
  return {
    state: { ...(row.state as Omit<GameState, 'campaign'>), campaign },
    eventSeq: row.eventSeq,
  };
}

/** hero_items mirrors each hero's item list, one row per item id with its count. */
async function writeItems(tx: Tx, list: HeroState[]): Promise<void> {
  await tx.delete(heroItems).where(
    inArray(
      heroItems.heroId,
      list.map((h) => h.id),
    ),
  );
  const rows = list.flatMap((h) => {
    const counts = new Map<string, number>();
    for (const id of h.items) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [...counts].map(([itemId, qty]) => ({ heroId: h.id, itemId, qty }));
  });
  if (rows.length) await tx.insert(heroItems).values(rows);
}
