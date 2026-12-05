// Tables, seats and joins (spec §4.5 join security, §6, F57; DECISIONS 77). The parent opens a family
// playthrough on the table device: one open table per playthrough, with a 4-letter code and the QR's
// 128-bit join token (only its hash is kept; a new one on every open). Kid devices join a seat by the
// QR (any time in the session) or the typed code (only while the lobby is open), and get a 128-bit
// seat token in an httpOnly cookie (only its hash is kept), valid until the session ends.
// SPEC-QUESTION: DECISIONS 77 (12-hour sessions, a new QR token per open, seats before heroes exist,
// which requests count as join attempts, empty seats only for the QR too).
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  JOIN_TRIES_PER_HOUR,
  LOBBY_MINUTES,
  MAX_SEATS,
  TABLE_SESSION_HOURS,
  type ArchetypeId,
  type JoinedSeat,
  type JoinLookup,
  type JoinSeat,
  type JoinView,
  type SeatInfo,
  type SeatView,
  type TableView,
  type Visibility,
} from '@questpal/shared';
import { and, eq, max, ne, sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { campaigns, campaignVersions, gameState, heroes, kidProfiles, playthroughs, seats, tables } from '../db/schema.js'; // prettier-ignore
import { SlidingWindow } from '../demo/limits.js';
import { appendTableEvents, type Tx } from '../play/play.repository.js';
import { TableHub } from '../play/table-hub.js';
import { SessionRecaps } from './session-recap.js';

export const NO_TABLE = 'no_table';
export const SEAT_TAKEN = 'seat_taken';
export const TOO_MANY_JOINS = 'too_many_joins';

const HOUR_MS = 60 * 60 * 1000;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** 128 random bits, base64url (22 characters). */
const token128 = () => randomBytes(16).toString('base64url');
const newCode = () =>
  Array.from({ length: JOIN_CODE_LENGTH }, () => JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)]).join(''); // prettier-ignore
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));

type TableRow = typeof tables.$inferSelect;
const lobbyUntil = (t: TableRow) => new Date(t.startedAt.getTime() + LOBBY_MINUTES * 60_000);
const sessionUntil = (t: TableRow) =>
  new Date(t.startedAt.getTime() + TABLE_SESSION_HOURS * HOUR_MS);

const noTable = () => new NotFoundException({ error: NO_TABLE });

/**
 * 10 join attempts per IP per hour (§4.5). shortcut: in memory, so a restart resets it and only one
 * API container counts (spec §13), and an IPv6 address counts alone, not by its /64; move it to
 * Postgres with the salted IP hash if joins are ever abused.
 */
@Injectable()
export class JoinLimits {
  private readonly perIp = new SlidingWindow(HOUR_MS);

  constructor(@Inject(CLOCK) private readonly now: Clock) {}

  /** 429 once this IP has used its 10 tries this hour. */
  check(ip: string): void {
    if (this.perIp.count(ip, this.now().getTime()) >= JOIN_TRIES_PER_HOUR)
      throw new HttpException({ error: TOO_MANY_JOINS }, 429);
  }

  count(ip: string): void {
    this.perIp.add(ip, this.now().getTime());
  }
}

/** A valid seat token's seat, for its device stream. */
export type SeatSession = {
  seatId: string;
  tableId: string;
  seatNo: number;
  heroId: string | null;
};

@Injectable()
export class TablesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(TableHub) private readonly hub: TableHub,
    @Inject(JoinLimits) private readonly limits: JoinLimits,
    @Inject(SessionRecaps) private readonly recaps: SessionRecaps,
  ) {}

  /**
   * Opens the family's playthrough on the table device: its open table (a new session when there is
   * none or the last one ran past 12 hours), with a fresh QR token. 404 for another family's.
   */
  async open(familyId: string, playthroughId: string): Promise<TableView> {
    const woken: string[] = [];
    const view = await this.db.transaction(async (tx) => {
      const [p] = await tx
        .select({ title: campaigns.title })
        .from(playthroughs)
        .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
        .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
        .where(
          and(
            eq(playthroughs.id, playthroughId),
            eq(playthroughs.familyId, familyId),
            eq(playthroughs.status, 'active'),
          ),
        )
        .for('update', { of: playthroughs }); // queues opens of one playthrough
      if (!p) throw noTable();
      const now = this.now();
      const joinToken = token128();
      let [t] = await tx
        .select()
        .from(tables)
        .where(and(eq(tables.playthroughId, playthroughId), ne(tables.status, 'ended')));
      if (t && sessionUntil(t) <= now) {
        if (await endIn(tx, t, now)) woken.push(t.id);
        t = undefined;
      }
      if (t) {
        [t] = await tx
          .update(tables)
          .set({ joinTokenHash: sha256(joinToken) })
          .where(eq(tables.id, t.id))
          .returning();
      } else {
        const [last] = await tx
          .select({ n: max(tables.sessionNo) })
          .from(tables)
          .where(eq(tables.playthroughId, playthroughId));
        // A code still open at another table conflicts on the partial unique index: draw again.
        for (let i = 0; !t && i < 20; i++)
          [t] = await tx
            .insert(tables)
            .values({
              playthroughId,
              code: newCode(),
              joinTokenHash: sha256(joinToken),
              sessionNo: (last?.n ?? 0) + 1,
              startedAt: now,
            })
            .onConflictDoNothing()
            .returning();
        if (!t) throw new Error('no free table code');
      }
      return {
        id: t!.id,
        playthroughId,
        title: p.title,
        code: t!.code,
        joinToken,
        status: t!.status,
        sessionNo: t!.sessionNo,
        lobbyUntil: lobbyUntil(t!).toISOString(),
        seats: await seatsOf(tx, t!),
      };
    });
    for (const id of woken) this.hub.notify(id);
    // The 12-hour end is a session end too: its recap first, so this session can show it.
    for (const id of woken) await this.recaps.write(id);
    return { ...view, lastTime: await this.recaps.lastTime(playthroughId, view.sessionNo) };
  }

  /** The table's seats before picking one (F58). Only a failed lookup counts as a join try. */
  async preview(input: JoinLookup, ip: string): Promise<JoinView> {
    this.limits.check(ip);
    const found = await this.joinable(this.db, input);
    if (!found) {
      this.limits.count(ip);
      throw noTable();
    }
    return {
      title: found.title,
      lobbyOpen: found.table.status === 'lobby' && lobbyUntil(found.table) > this.now(),
      seats: await seatsOf(this.db, found.table),
    };
  }

  /**
   * Takes an empty seat (every attempt counts toward the IP's 10 an hour). Returns the raw seat token
   * for the cookie, once; the table hears "Someone joined Seat n".
   */
  async join(
    input: JoinSeat,
    ip: string,
  ): Promise<{ seat: JoinedSeat; token: string; expires: Date }> {
    this.limits.check(ip);
    this.limits.count(ip);
    const result = await this.db.transaction(async (tx) => {
      const found = await this.joinable(tx, input);
      if (!found) throw noTable();
      const t = found.table;
      // The playthrough's lock (taken again by appendTableEvents) queues joins, so a seat is taken once.
      await tx
        .select({ id: playthroughs.id })
        .from(playthroughs)
        .where(eq(playthroughs.id, t.playthroughId))
        .for('update');
      const slot = (await seatsOf(tx, t)).find((s) => s.seatNo === input.seatNo);
      if (!slot) throw new NotFoundException({ error: NO_TABLE });
      if (slot.taken) throw new HttpException({ error: SEAT_TAKEN }, 409);
      const token = token128();
      const expires = sessionUntil(t);
      await tx.insert(seats).values({
        tableId: t.id,
        seatNo: slot.seatNo,
        heroId: slot.heroId,
        tokenHash: sha256(token),
        expiresAt: expires,
      });
      await appendTableEvents(tx, t.playthroughId, t.id, [
        { type: 'seat_joined', visibility: 'public', payload: { seatNo: slot.seatNo, heroId: slot.heroId, name: slot.name } }, // prettier-ignore
      ]);
      return { seat: { tableId: t.id, seatNo: slot.seatNo, heroId: slot.heroId }, token, expires };
    });
    this.hub.notify(result.seat.tableId);
    return result;
  }

  /** A parent frees a seat (§4.5): its token stops working and its stream closes. */
  async removeSeat(familyId: string, tableId: string, seatNo: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      const t = await familyTable(tx, familyId, tableId);
      const gone = await tx
        .delete(seats)
        .where(and(eq(seats.tableId, t.id), eq(seats.seatNo, seatNo)))
        .returning({ id: seats.id, heroId: seats.heroId });
      if (!gone.length) throw new NotFoundException({ error: 'no_seat' });
      // Before the game exists the seat's hero is only a draft: it goes with the phone, so the
      // seat is open again and its kid may make a hero elsewhere (F64). After, a hero waits for
      // the phone that rejoins it.
      const [started] = await tx.select({ id: gameState.playthroughId }).from(gameState).where(eq(gameState.playthroughId, t.playthroughId)); // prettier-ignore
      if (!started && gone[0]!.heroId)
        await tx.delete(heroes).where(eq(heroes.id, gone[0]!.heroId));
      await appendTableEvents(tx, t.playthroughId, t.id, [
        { type: 'seat_removed', visibility: 'public', payload: { seatNo } },
      ]);
    });
    this.hub.notify(tableId);
  }

  /** Ends the table session: every seat token expires with it (§4.5). */
  async end(familyId: string, tableId: string): Promise<void> {
    const ended = await this.db.transaction(async (tx) =>
      endIn(tx, await familyTable(tx, familyId, tableId), this.now()),
    );
    this.hub.notify(tableId);
    if (ended) await this.recaps.write(tableId); // §4.7 step 1: the players stopped
  }

  /** The family's table, for its stream; null for another family's or an unknown one. */
  async ofFamily(familyId: string, tableId: string): Promise<TableRow | null> {
    const [row] = await this.db
      .select({ t: tables })
      .from(tables)
      .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
      .where(and(eq(tables.id, tableId), eq(playthroughs.familyId, familyId)));
    return row?.t ?? null;
  }

  async status(tableId: string): Promise<TableRow['status'] | null> {
    const [t] = await this.db
      .select({ status: tables.status })
      .from(tables)
      .where(eq(tables.id, tableId));
    return t?.status ?? null;
  }

  /** The seat a token holds, while its table session lasts; null otherwise (or when removed). */
  async seatOf(token: string | undefined): Promise<SeatSession | null> {
    if (!token) return null;
    const [row] = await this.db
      .select({
        seatId: seats.id,
        tableId: seats.tableId,
        seatNo: seats.seatNo,
        heroId: seats.heroId,
        expiresAt: seats.expiresAt,
        status: tables.status,
      })
      .from(seats)
      .innerJoin(tables, eq(tables.id, seats.tableId))
      // An index lookup by the hash, not a compare of secrets: the 128-bit token itself is never stored.
      .where(eq(seats.tokenHash, sha256(token)));
    if (!row || row.status === 'ended' || row.expiresAt <= this.now()) return null;
    return { seatId: row.seatId, tableId: row.tableId, seatNo: row.seatNo, heroId: row.heroId };
  }

  /**
   * The player device's start (F60): its seat, the table's title, theme and seats, and whether its
   * kid may use the mic. Everything is reached from the seat token, never from the request.
   */
  async seatInfo(seat: SeatSession): Promise<SeatInfo | null> {
    const [row] = await this.db
      .select({
        t: tables,
        title: campaigns.title,
        themeId: sql<string>`${campaignVersions.json} -> 'meta' ->> 'themeId'`,
      })
      .from(tables)
      .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
      .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
      .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
      .where(eq(tables.id, seat.tableId));
    if (!row) return null;
    const kid = await this.kidSettings(seat);
    const [snap] = await this.db
      .select({ id: gameState.playthroughId })
      .from(gameState)
      .where(eq(gameState.playthroughId, row.t.playthroughId));
    return {
      tableId: row.t.id,
      seatNo: seat.seatNo,
      heroId: seat.heroId,
      title: row.title,
      themeId: row.themeId,
      status: row.t.status,
      started: !!snap,
      ...kid,
      seats: await seatsOf(this.db, row.t),
    };
  }

  /**
   * The seat's kid's play settings (mic, real dice; §10.4), off without a hero or a kid profile.
   * The hero comes from the seat token and must be of the seat's table's playthrough.
   */
  async kidSettings(seat: SeatSession): Promise<{ mic: boolean; realDice: boolean }> {
    const [kid] = seat.heroId
      ? await this.db
          .select({ mic: kidProfiles.micEnabled, realDice: kidProfiles.realDice })
          .from(heroes)
          .innerJoin(kidProfiles, eq(kidProfiles.id, heroes.kidProfileId))
          .innerJoin(tables, eq(tables.playthroughId, heroes.playthroughId))
          .where(and(eq(heroes.id, seat.heroId), eq(tables.id, seat.tableId)))
      : [];
    return { mic: kid?.mic ?? false, realDice: kid?.realDice ?? false };
  }

  /** Whether the seat still exists (a parent may have removed it), and its table's state. */
  async seatState(seatId: string): Promise<{ viewer: Visibility; ended: boolean } | null> {
    const [row] = await this.db
      .select({ heroId: seats.heroId, expiresAt: seats.expiresAt, status: tables.status })
      .from(seats)
      .innerJoin(tables, eq(tables.id, seats.tableId))
      .where(eq(seats.id, seatId));
    if (!row) return null;
    const ended = row.status === 'ended';
    if (!ended && row.expiresAt <= this.now()) return null;
    return { viewer: row.heroId ? `hero:${row.heroId}` : 'public', ended };
  }

  /**
   * The open table a code (and maybe the QR token) reaches: the QR's token works for the whole
   * session, a typed code only while the lobby is open (≤30 minutes, until Chapter 1).
   */
  private async joinable(q: Db | Tx, input: JoinLookup) {
    const [row] = await q
      .select({ t: tables, title: campaigns.title })
      .from(tables)
      .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
      .innerJoin(campaignVersions, eq(campaignVersions.id, playthroughs.campaignVersionId))
      .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
      .where(and(eq(tables.code, input.code), ne(tables.status, 'ended')));
    if (!row) return null;
    const now = this.now();
    if (sessionUntil(row.t) <= now) return null;
    const byQr = input.token !== undefined && sameHash(sha256(input.token), row.t.joinTokenHash);
    const lobbyOpen = row.t.status === 'lobby' && lobbyUntil(row.t) > now;
    return byQr || lobbyOpen ? { table: row.t, title: row.title } : null;
  }
}

/**
 * The family's open table, or 404 (also for another family's, so ids can't be probed). Locks its
 * playthrough first, before any write, the same order as open() and join(), so they can't deadlock.
 */
async function familyTable(tx: Tx, familyId: string, tableId: string): Promise<TableRow> {
  const [row] = await tx
    .select({ t: tables })
    .from(tables)
    .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
    .where(
      and(eq(tables.id, tableId), eq(playthroughs.familyId, familyId), ne(tables.status, 'ended')),
    )
    .for('update', { of: playthroughs });
  if (!row) throw noTable();
  return row.t;
}

/** Ends the table's session (once: an ended table is left as it was); true if this call ended it. */
export async function endIn(
  tx: Tx,
  t: Pick<TableRow, 'id' | 'playthroughId'>,
  now: Date,
): Promise<boolean> {
  // The playthrough's log lock first, the order every turn takes, so an end can't deadlock a turn.
  await tx
    .select({ id: playthroughs.id })
    .from(playthroughs)
    .where(eq(playthroughs.id, t.playthroughId))
    .for('update');
  const ended = await tx
    .update(tables)
    .set({ status: 'ended', endedAt: now })
    .where(and(eq(tables.id, t.id), ne(tables.status, 'ended')))
    .returning({ id: tables.id });
  if (!ended.length) return false;
  await tx.update(seats).set({ expiresAt: now }).where(eq(seats.tableId, t.id));
  await appendTableEvents(tx, t.playthroughId, t.id, [
    { type: 'table_ended', visibility: 'public', payload: {} },
  ]);
  return true;
}

/**
 * The table's seats. Before the game exists (a library start, §4.5) there are four, each showing
 * the hero a kid made at it so far (F64); after, one per hero who isn't a companion, in party
 * order, at the seat number the hero was made at (or its place in the party for a hero made
 * elsewhere).
 */
export async function seatsOf(q: Db | Tx, t: TableRow): Promise<SeatView[]> {
  const [snap] = await q
    .select({ state: gameState.state })
    .from(gameState)
    .where(eq(gameState.playthroughId, t.playthroughId));
  const rows = await q
    .select({
      id: heroes.id,
      name: heroes.name,
      archetype: heroes.archetype,
      seatNo: heroes.seatNo,
    })
    .from(heroes)
    .where(and(eq(heroes.playthroughId, t.playthroughId), eq(heroes.isCompanion, false)));
  const kids = new Map(rows.map((r) => [r.id, r]));
  type Hero = { id: string; name: string; archetype: ArchetypeId };
  const party = ((snap?.state as { heroes?: Hero[] } | undefined)?.heroes ?? []).filter((h) => kids.has(h.id)); // prettier-ignore
  const taken = new Set(
    (await q.select({ n: seats.seatNo }).from(seats).where(eq(seats.tableId, t.id))).map(
      (s) => s.n,
    ),
  );
  const slot = (seatNo: number, h: Hero | undefined) => ({ seatNo, heroId: h?.id ?? null, name: h?.name ?? null, archetype: h?.archetype ?? null }); // prettier-ignore
  const slots = snap
    ? party.map((h, i) => slot(kids.get(h.id)!.seatNo ?? i + 1, h))
    : Array.from({ length: MAX_SEATS }, (_, i) =>
        slot(
          i + 1,
          rows.find((r) => r.seatNo === i + 1),
        ),
      );
  return slots.map((s) => ({ ...s, taken: taken.has(s.seatNo) }));
}
