// Gathered rounds (spec §4.6 Exploring, §7.4, F61; DECISIONS 81). Each seated hero's device sends
// its draft and Ready; when every seated, standing hero is ready, or 60 s after the round opened,
// one DM turn resolves it. The round lives in memory: drafts are never stored, only the actions the
// DM resolved (`turns.actions`, as in the demo). A turn's reply reaches the devices as its log row,
// after the output check (TurnService); the round's state reaches them as live `round`/`writing`
// messages (TableStreams reads `view()`).
// shortcut: in memory, so one API container (spec §13) and a restart drops open drafts; a device's
// stream reconnecting wakes the table again (a fresh round). Move it to Postgres if the API scales out.
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  ROUND_SECONDS,
  TABLE_SESSION_HOURS,
  type SeatAction,
  type TableStreamEvent,
} from '@questpal/shared';
import type { HeroState } from '@questpal/rules';
import { and, eq, isNotNull } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { gameState, heroes, seats, tables, turns } from '../db/schema.js';
import { FlagsService } from '../flags/flags.service.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { TableHub } from '../play/table-hub.js';
import { TurnGate } from '../turns/turn-gate.js';
import { TurnService } from '../turns/turn.service.js';
import type { SeatSession } from './tables.js';

export const ROUND_TIMER = Symbol('ROUND_TIMER');
/** Calls `fn` once after `ms`; returns its cancel. Injected, so tests fire the 60 s themselves. */
export type RoundTimer = (ms: number, fn: () => void) => () => void;
export const realTimer: RoundTimer = (ms, fn) => {
  const t = setTimeout(fn, ms);
  t.unref(); // an open round never keeps the process alive
  return () => clearTimeout(t);
};

type Draft = { text: string; ready: boolean };
type Open = {
  phase: 'open';
  playthroughId: string;
  endsAt: Date;
  /** The seated heroes still standing, in party order: "everyone" for Ready. */
  heroes: string[];
  drafts: Map<string, Draft>;
  cancel: () => void;
};
/** `opening`: the DM's first scene, which devices don't see as a round (they stay in the lobby). */
type Round = Open | { phase: 'writing'; playthroughId: string; opening: boolean };

export const DM_WRITING = 'dm_writing';
export const NO_ROUND = 'no_round';

@Injectable()
export class RoundService implements OnModuleDestroy {
  private readonly logger = new Logger(RoundService.name);
  private readonly rounds = new Map<string, Round>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(TableHub) private readonly hub: TableHub,
    @Inject(TurnService) private readonly turns: TurnService,
    @Inject(TurnGate) private readonly gate: TurnGate,
    @Inject(InputGuard) private readonly guard: InputGuard,
    @Inject(FlagsService) private readonly flags: FlagsService,
    @Inject(ROUND_TIMER) private readonly timer: RoundTimer,
  ) {}

  onModuleDestroy(): void {
    for (const r of this.rounds.values()) if (r.phase === 'open') r.cancel();
    this.rounds.clear();
  }

  /** What the table's devices show of its round now: no draft text, only who is ready. */
  view(tableId: string): Extract<TableStreamEvent, { type: 'round' | 'writing' }> | null {
    const r = this.rounds.get(tableId);
    if (!r) return null;
    if (r.phase === 'writing') return r.opening ? null : { type: 'writing' };
    const heroes = Object.fromEntries(
      r.heroes.map((id) => [id, r.drafts.get(id)?.ready ? ('ready' as const) : ('thinking' as const)]), // prettier-ignore
    );
    return { type: 'round', endsAt: r.endsAt.toISOString(), heroes };
  }

  /**
   * Starts play when it can (a device's stream opened, a seat was taken): a playthrough that has
   * had turns gets a round; a new one gets the DM's opening scene once every hero has a seat.
   * Never throws: a failure leaves the table as it was, for the next wake.
   */
  async wake(tableId: string): Promise<void> {
    try {
      if (this.rounds.has(tableId)) return;
      const t = await this.live(tableId);
      if (!t) return;
      const party = await this.party(t.playthroughId, tableId);
      if (!party) return; // no heroes yet (F64 makes them at the table)
      const [played] = await this.db
        .select({ id: turns.id })
        .from(turns)
        .where(eq(turns.playthroughId, t.playthroughId))
        .limit(1);
      if (this.rounds.has(tableId)) return; // another device's wake got here first
      if (played) await this.open(tableId, t.playthroughId);
      else if (party.every((h) => h.seated)) await this.resolve(tableId, t.playthroughId, null);
    } catch (e) {
      this.logger.warn(`Waking table ${tableId} failed: ${(e as Error).name}`);
    }
  }

  /** A device's draft and Ready for the open round (409 while the DM writes or with no round). */
  async act(seat: SeatSession, input: SeatAction): Promise<void> {
    const heroId = seat.heroId;
    if (!heroId) throw new ConflictException({ error: 'no_hero' });
    const r = this.rounds.get(seat.tableId);
    if (!r) throw new ConflictException({ error: NO_ROUND });
    if (r.phase === 'writing') throw new ConflictException({ error: DM_WRITING });
    const members = await this.members(r.playthroughId, seat.tableId);
    if (this.rounds.get(seat.tableId) !== r) throw new ConflictException({ error: DM_WRITING });
    if (!members.includes(heroId)) throw new ConflictException({ error: 'not_in_round' }); // knocked out
    r.heroes = members;
    r.drafts.set(heroId, { text: input.text.trim(), ready: input.ready });
    this.hub.notify(seat.tableId);
    if (members.every((id) => r.drafts.get(id)?.ready))
      void this.resolve(seat.tableId, r.playthroughId, r);
  }

  /** Opens a round: 60 s from now, everyone thinking. */
  private async open(tableId: string, playthroughId: string): Promise<void> {
    const heroes = await this.members(playthroughId, tableId);
    const round: Open = {
      phase: 'open',
      playthroughId,
      endsAt: new Date(this.now().getTime() + ROUND_SECONDS * 1000),
      heroes,
      drafts: new Map(),
      cancel: () => {},
    };
    round.cancel = this.timer(ROUND_SECONDS * 1000, () => void this.expire(tableId, round));
    const prev = this.rounds.get(tableId);
    if (prev?.phase === 'open') prev.cancel();
    this.rounds.set(tableId, round);
    this.hub.notify(tableId);
  }

  /** The 60 s are up: the DM resolves the drafts it has; with none, a fresh 60 s. */
  private async expire(tableId: string, round: Open): Promise<void> {
    try {
      if (this.rounds.get(tableId) !== round) return;
      const t = await this.live(tableId);
      if (this.rounds.get(tableId) !== round) return;
      if (!t) {
        this.rounds.delete(tableId); // the session ended: no more rounds
        return;
      }
      if ([...round.drafts.values()].some((d) => d.text))
        await this.resolve(tableId, round.playthroughId, round); // prettier-ignore
      else await this.open(tableId, round.playthroughId);
    } catch (e) {
      this.logger.warn(`Round timer for table ${tableId} failed: ${(e as Error).name}`);
    }
  }

  /**
   * One DM turn for the round's drafts (none for the opening scene). Every draft goes through the
   * input guardrails first (§7.10 layers 1–2); a blocked one never reaches the DM (F67 adds the
   * family's answers to each verdict). Afterwards a new round opens, unless the adventure ended.
   */
  private async resolve(tableId: string, playthroughId: string, round: Open | null): Promise<void> {
    round?.cancel();
    this.rounds.set(tableId, { phase: 'writing', playthroughId, opening: !round });
    this.hub.notify(tableId);
    let played = false;
    let ended = false;
    try {
      // Paused: no classifier spend either; the round opens again with its drafts gone.
      if (!(await this.flags.isEnabled('family_enabled'))) return;
      const actions = round ? await this.checked(round) : [];
      if (round && !actions.length) return;
      if (!this.gate.enter(playthroughId)) {
        this.logger.warn(`Round for table ${tableId} skipped: a turn is already running`);
        return;
      }
      try {
        // The DM has opened the story: the typed code stops joining (QR still works, §4.5).
        await this.db
          .update(tables)
          .set({ status: 'playing' })
          .where(and(eq(tables.id, tableId), eq(tables.status, 'lobby')));
        // The drafts passed the input check (`turns.safety_verdict`); the opening has none.
        const r = await this.turns.run(playthroughId, actions, { mode: 'family', tableId, ...(actions.length && { safetyVerdict: 'ok' as const }) }); // prettier-ignore
        played = r.ok;
        ended = r.ok && r.ended;
      } finally {
        this.gate.leave(playthroughId);
      }
    } catch (e) {
      this.logger.warn(`Round for table ${tableId} failed: ${(e as Error).name}`);
    } finally {
      // The devices cleared their drafts on `writing`, so a failed round reopens empty too. An
      // opening that wrote no scene leaves the table as it was: the next wake tries again.
      const over = ended || (!round && !played) || !(await this.live(tableId).catch(() => null));
      if (over) this.rounds.delete(tableId);
      else await this.open(tableId, playthroughId).catch(() => this.rounds.delete(tableId));
      this.hub.notify(tableId);
    }
  }

  /** The drafts with words, in party order, that passed the input guardrails. */
  private async checked(round: Open) {
    const drafts = round.heroes.flatMap((heroId) => {
      const text = round.drafts.get(heroId)?.text;
      return text ? [{ heroId, text }] : [];
    });
    const verdicts = await Promise.all(
      drafts.map((d) => this.guard.check(d.text, { category: 'family', kind: 'input' })),
    );
    return drafts.filter((_, i) => verdicts[i]!.ok);
  }

  /** The table if it is still in session (not ended, under 12 hours old). */
  private async live(tableId: string) {
    const [t] = await this.db
      .select({
        playthroughId: tables.playthroughId,
        status: tables.status,
        startedAt: tables.startedAt,
      }) // prettier-ignore
      .from(tables)
      .where(eq(tables.id, tableId));
    const over =
      t && t.startedAt.getTime() + TABLE_SESSION_HOURS * 3_600_000 <= this.now().getTime();
    return t && t.status !== 'ended' && !over ? t : null;
  }

  /** The party's kid heroes (no companion), whether each has a seat; null before the game exists. */
  private async party(playthroughId: string, tableId: string) {
    const [snap] = await this.db
      .select({ state: gameState.state })
      .from(gameState)
      .where(eq(gameState.playthroughId, playthroughId));
    // No game yet, or the adventure is over: no more rounds (and no classifier spend on drafts).
    if (!snap || (snap.state as { finished?: boolean }).finished) return null;
    const companions = new Set(
      (
        await this.db
          .select({ id: heroes.id })
          .from(heroes)
          .where(and(eq(heroes.playthroughId, playthroughId), eq(heroes.isCompanion, true)))
      ).map((h) => h.id),
    );
    const seated = new Set(
      (
        await this.db
          .select({ heroId: seats.heroId })
          .from(seats)
          .where(and(eq(seats.tableId, tableId), isNotNull(seats.heroId)))
      ).map((s) => s.heroId),
    );
    const list = ((snap.state as { heroes: HeroState[] }).heroes ?? []).filter((h) => !companions.has(h.id)); // prettier-ignore
    return list.length ? list.map((h) => ({ id: h.id, hp: h.hp, seated: seated.has(h.id) })) : null;
  }

  /** Who the round waits for: seated heroes still standing (a knocked-out hero sits it out). */
  private async members(playthroughId: string, tableId: string): Promise<string[]> {
    return ((await this.party(playthroughId, tableId)) ?? [])
      .filter((h) => h.seated && h.hp > 0)
      .map((h) => h.id);
  }
}
