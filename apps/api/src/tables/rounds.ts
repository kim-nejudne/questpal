// Gathered rounds (spec §4.6 Exploring, §7.4, F61; DECISIONS 81). Each seated hero's device sends
// its draft and Ready; when every seated, standing hero is ready, or 60 s after the round opened,
// one DM turn resolves it. The round lives in memory: drafts are never stored, only the actions the
// DM resolved (`turns.actions`, as in the demo). A turn's reply reaches the devices as its log row,
// after the output check (TurnService); the round's state reaches them as live `round`/`writing`
// messages (TableStreams reads `view()`). A round asks everyone, the heroes the DM put in the
// spotlight, or in a fight only the hero whose turn it is (F62, `turn-order.ts`); the others may
// draft, and their drafts wait for their turn.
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
  IDLE_END_MINUTES,
  ROUND_SECONDS,
  SESSION_LIMIT_DEFAULT,
  TABLE_SESSION_HOURS,
  WRAP_UP_MINUTES,
  type KidNote,
  type RoundMode,
  type SeatAction,
  type TableStreamEvent,
} from '@questpal/shared';
import type { GameState } from '@questpal/rules';
import { and, eq, isNotNull } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { AlertService } from '../alerts/alert.service.js';
import { gameState, heroes, kidProfiles, parentSettings, playthroughs, seats, tables, turns } from '../db/schema.js'; // prettier-ignore
import { FlagsService } from '../flags/flags.service.js';
import type { Verdict } from '../guardrails/code-layer.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { TableHub } from '../play/table-hub.js';
import { TurnGate } from '../turns/turn-gate.js';
import type { EndTurnInput } from '../dm/tools.js';
import { TurnService } from '../turns/turn.service.js';
import { SessionRecaps } from './session-recap.js';
import { endIn, type SeatSession } from './tables.js';
import { countSpotlight, quietHeroes, whoActs } from './turn-order.js';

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
  /** The seated heroes still standing, in party order. */
  heroes: string[];
  mode: RoundMode;
  /** Of `heroes`, who may send: the round resolves when all of them are ready. */
  actors: string[];
  /** Everyone's drafts; the others' wait for their turn. */
  drafts: Map<string, Draft>;
  /** Heroes whose words the last round held back, and why (F67). */
  notes: Record<string, KidNote>;
  cancel: () => void;
};
/**
 * `opening`: the DM's first scene, which devices don't see as a round (they stay in the lobby).
 * `paused`: a real-world worry (§10.1); `tables.paused_at` keeps it across a restart.
 */
type Round =
  | Open
  | { phase: 'writing'; playthroughId: string; opening: boolean }
  | { phase: 'paused'; playthroughId: string };

/** What a kid's device says for each verdict that holds their words back (F67, DECISIONS 87). */
const NOTE: Record<Exclude<Verdict, 'ok' | 'worry'>, KidNote> = {
  'personal-info': 'personal-info',
  unsafe: 'redirect',
  injection: 'redirect',
  'off-topic': 'off-topic', // a link or too long (the code layer); the classifier's goes to the DM
};

type LiveTable = NonNullable<Awaited<ReturnType<RoundService['live']>>>;

export const DM_WRITING = 'dm_writing';
export const NO_ROUND = 'no_round';
export const NOT_YOUR_TURN = 'not_your_turn';
export const PAUSED = 'paused';

@Injectable()
export class RoundService implements OnModuleDestroy {
  private readonly logger = new Logger(RoundService.name);
  private readonly rounds = new Map<string, Round>();
  /** When someone last acted at each table (a draft, a turn, a wake): for the idle end. */
  // shortcut: in memory, so a restart restarts the idle count (the 12-hour end still bounds it); store it on `tables` if that matters.
  private readonly activeAt = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(TableHub) private readonly hub: TableHub,
    @Inject(TurnService) private readonly turns: TurnService,
    @Inject(TurnGate) private readonly gate: TurnGate,
    @Inject(InputGuard) private readonly guard: InputGuard,
    @Inject(FlagsService) private readonly flags: FlagsService,
    @Inject(AlertService) private readonly alerts: AlertService,
    @Inject(ROUND_TIMER) private readonly timer: RoundTimer,
    @Inject(SessionRecaps) private readonly recaps: SessionRecaps,
  ) {}

  onModuleDestroy(): void {
    for (const r of this.rounds.values()) if (r.phase === 'open') r.cancel();
    this.rounds.clear();
    this.activeAt.clear();
  }

  /** What the table's devices show of its round now: no draft text, only who is ready. */
  view(
    tableId: string,
  ): Extract<TableStreamEvent, { type: 'round' | 'writing' | 'paused' }> | null {
    const r = this.rounds.get(tableId);
    if (!r) return null;
    if (r.phase === 'paused') return { type: 'paused' };
    if (r.phase === 'writing') return r.opening ? null : { type: 'writing' };
    const state = (id: string) =>
      !r.actors.includes(id) ? ('waiting' as const) : r.drafts.get(id)?.ready ? ('ready' as const) : ('thinking' as const); // prettier-ignore
    const heroes = Object.fromEntries(r.heroes.map((id) => [id, state(id)]));
    const notes = Object.keys(r.notes).length ? { notes: r.notes } : {};
    return { type: 'round', endsAt: r.endsAt.toISOString(), heroes, mode: r.mode, ...notes };
  }

  /**
   * The playthrough when a round is open (not the DM writing) with this standing, seated hero in it
   * (F63's rolls); with `asked`, only when the round asks them (their turn, for device actions).
   */
  playing(tableId: string, heroId: string, asked = false): string | null {
    const r = this.rounds.get(tableId);
    if (r?.phase !== 'open') return null;
    return (asked ? r.actors : r.heroes).includes(heroId) ? r.playthroughId : null;
  }

  /** The playthrough while any round is open on the table (not the DM writing): F65's level-up. */
  between(tableId: string): string | null {
    const r = this.rounds.get(tableId);
    return r?.phase === 'open' ? r.playthroughId : null;
  }

  /**
   * After a device action: a potion drunk in a fight ends the hero's turn in the engine, so the open
   * round moves on to whoever the fight asks now. Drafts are kept (un-ready), as between rounds.
   */
  async refresh(tableId: string): Promise<void> {
    const r = this.rounds.get(tableId);
    if (r?.phase !== 'open' || r.mode !== 'combat') return;
    const { members, combat } = await this.members(r.playthroughId, tableId);
    if (this.rounds.get(tableId) !== r) return;
    const now = whoActs(combat, members, undefined);
    if (now.mode === r.mode && now.actors.join() === r.actors.join()) return;
    await this.open(tableId, r.playthroughId, undefined, r.drafts, r, r.notes);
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
      if (t.pausedAt) {
        this.rounds.set(tableId, { phase: 'paused', playthroughId: t.playthroughId });
        return this.hub.notify(tableId);
      }
      // A device arriving with no round open (the lobby, a restart) is someone at the table.
      this.activeAt.set(tableId, this.now().getTime());
      if (await this.ended(tableId, t)) return;
      const party = await this.party(t.playthroughId, tableId);
      if (!party) return; // no heroes yet (F64 makes them at the table)
      const [played] = await this.db
        .select({ id: turns.id })
        .from(turns)
        .where(eq(turns.playthroughId, t.playthroughId))
        .limit(1);
      if (this.rounds.has(tableId)) return; // another device's wake got here first
      // shortcut: a restart forgets the last turn's spotlight (party round); store `next` to keep it.
      if (played) await this.open(tableId, t.playthroughId);
      else if (party.heroes.every((h) => h.seated)) await this.resolve(tableId, t.playthroughId, null); // prettier-ignore
    } catch (e) {
      this.logger.warn(`Waking table ${tableId} failed: ${(e as Error).name}`);
    }
  }

  /**
   * A device's draft and Ready for the open round (409 while the DM writes or with no round). A hero
   * the round doesn't ask may draft (kept for their turn), but Ready is 409 `not_your_turn`.
   */
  async act(seat: SeatSession, input: SeatAction): Promise<void> {
    const heroId = seat.heroId;
    if (!heroId) throw new ConflictException({ error: 'no_hero' });
    const r = this.rounds.get(seat.tableId);
    if (!r) throw new ConflictException({ error: NO_ROUND });
    if (r.phase === 'paused') throw new ConflictException({ error: PAUSED });
    if (r.phase === 'writing') throw new ConflictException({ error: DM_WRITING });
    const { members } = await this.members(r.playthroughId, seat.tableId);
    if (this.rounds.get(seat.tableId) !== r) throw new ConflictException({ error: DM_WRITING });
    if (!members.includes(heroId)) throw new ConflictException({ error: 'not_in_round' }); // knocked out
    r.heroes = members;
    const actors = r.mode === 'party' ? members : r.actors.filter((id) => members.includes(id));
    // The asked hero's seat was freed: everyone may act, so the round can't wait on nobody.
    if (!actors.length) r.mode = 'party';
    r.actors = actors.length ? actors : members;
    const asked = r.actors.includes(heroId);
    // Out of turn the words are kept for the hero's turn, but Ready is refused.
    r.drafts.set(heroId, { text: input.text.trim(), ready: input.ready && asked });
    this.activeAt.set(seat.tableId, this.now().getTime());
    if (input.ready && !asked) throw new ConflictException({ error: NOT_YOUR_TURN });
    this.hub.notify(seat.tableId);
    if (r.actors.every((id) => r.drafts.get(id)?.ready))
      void this.resolve(seat.tableId, r.playthroughId, r);
  }

  /**
   * Opens a round, 60 s from now: in a fight the hero on turn, after the DM's spotlight its heroes,
   * else everyone. `kept` drafts (of heroes the last round didn't ask) come back un-ready.
   */
  private async open(
    tableId: string,
    playthroughId: string,
    next?: EndTurnInput['next'],
    kept: Map<string, Draft> = new Map(),
    /** Replace only this round: it may have gone to the DM (or timed out) meanwhile. */
    only?: Open,
    notes: Record<string, KidNote> = {},
  ): Promise<void> {
    // A new round, not a fight moving on (`only`): first, is the session over?
    if (!only) {
      const t = await this.live(tableId);
      if (t && (await this.ended(tableId, t))) return;
    }
    const { members: heroes, combat } = await this.members(playthroughId, tableId);
    if (only && this.rounds.get(tableId) !== only) return;
    const drafts = new Map(
      [...kept].filter(([id, d]) => heroes.includes(id) && d.text).map(([id, d]) => [id, { text: d.text, ready: false }]), // prettier-ignore
    );
    const round: Open = {
      phase: 'open',
      playthroughId,
      endsAt: new Date(this.now().getTime() + ROUND_SECONDS * 1000),
      heroes,
      ...whoActs(combat, heroes, next),
      drafts,
      notes,
      cancel: () => {},
    };
    round.cancel = this.timer(ROUND_SECONDS * 1000, () => void this.expire(tableId, round));
    const prev = this.rounds.get(tableId);
    if (prev?.phase === 'open') prev.cancel();
    this.rounds.set(tableId, round);
    this.hub.notify(tableId);
  }

  /**
   * The 60 s are up: the DM resolves the asked heroes' drafts; with none, a fresh 60 s (a spotlight
   * nobody took becomes a party round; a fight waits on its hero, or the next if their seat is freed).
   */
  private async expire(tableId: string, round: Open): Promise<void> {
    try {
      if (this.rounds.get(tableId) !== round) return;
      const t = await this.live(tableId);
      if (this.rounds.get(tableId) !== round) return;
      if (!t) {
        this.rounds.delete(tableId); // the session ended: no more rounds
        return;
      }
      if (round.actors.some((id) => round.drafts.get(id)?.text))
        await this.resolve(tableId, round.playthroughId, round);
      else await this.open(tableId, round.playthroughId, undefined, round.drafts);
    } catch (e) {
      this.logger.warn(`Round timer for table ${tableId} failed: ${(e as Error).name}`);
    }
  }

  /**
   * One DM turn for the round's drafts (none for the opening scene). Every draft goes through the
   * input guardrails first (§7.10 layers 1–2), then the family's answer to its verdict (§10.1, F67):
   * off-topic words reach the DM with a "yes, and" hint; personal info, unsafe or rude words never
   * reach it (their device gets a note); a real-world worry pauses the table and alerts the parent.
   * Afterwards a new round opens, unless the adventure ended or the table paused.
   * Spotlight hints (§8): heroes far behind on rounds acted this session are named to the DM.
   */
  private async resolve(tableId: string, playthroughId: string, round: Open | null): Promise<void> {
    round?.cancel();
    this.rounds.set(tableId, { phase: 'writing', playthroughId, opening: !round });
    this.hub.notify(tableId);
    const kept = new Map([...(round?.drafts ?? [])].filter(([id]) => !round!.actors.includes(id)));
    let played = false;
    let ended = false;
    let paused = false;
    let notes: Record<string, KidNote> = {};
    let next: EndTurnInput['next'] | undefined;
    try {
      // Paused: no classifier spend either; the round opens again without the asked heroes' drafts
      // (the others' kept drafts carry on, and are checked on their own turn).
      if (!(await this.flags.isEnabled('family_enabled'))) return;
      const c = round ? await this.checked(round) : { actions: [], offTopic: [], notes: {}, worry: null }; // prettier-ignore
      notes = c.notes;
      if (c.worry) {
        paused = true;
        return await this.pause(tableId, playthroughId, c.worry);
      }
      const actions = c.actions;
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
        const spotlight = round ? await this.quiet(tableId, playthroughId) : [];
        const strictness = await this.strictness(playthroughId);
        const { names } = await this.members(playthroughId, tableId);
        const offTopic = c.offTopic.map((id) => names.get(id) ?? id);
        const t = await this.live(tableId);
        const left = t && this.leftMs(t);
        const wrapUp = left == null ? false : left <= 0 ? ('last' as const) : left <= WRAP_UP_MINUTES * 60_000; // prettier-ignore
        // The drafts passed the input check (`turns.safety_verdict`); the opening has none.
        const safetyVerdict = c.offTopic.length ? ('off-topic' as const) : ('ok' as const);
        const r = await this.turns.run(playthroughId, actions, { mode: 'family', tableId, spotlight, strictness, offTopic, wrapUp, ...(actions.length && { safetyVerdict }) }); // prettier-ignore
        played = r.ok;
        if (played) this.activeAt.set(tableId, this.now().getTime());
        ended = r.ok && r.ended;
        if (r.ok) next = r.next;
        if (r.ok && actions.length)
          await this.counted(
            tableId,
            actions.map((a) => a.heroId),
          );
      } finally {
        this.gate.leave(playthroughId);
      }
    } catch (e) {
      this.logger.warn(`Round for table ${tableId} failed: ${(e as Error).name}`);
    } finally {
      // The devices cleared their drafts on `writing`, so a failed round reopens empty too. An
      // opening that wrote no scene leaves the table as it was: the next wake tries again. A paused
      // table waits for a grown-up (`resume`).
      const over = ended || (!round && !played) || !(await this.live(tableId).catch(() => null));
      if (paused && !over) this.rounds.set(tableId, { phase: 'paused', playthroughId });
      else if (over) {
        this.rounds.delete(tableId);
        this.activeAt.delete(tableId);
      }
      else await this.open(tableId, playthroughId, next, kept, undefined, notes).catch(() => this.rounds.delete(tableId)); // prettier-ignore
      this.hub.notify(tableId);
    }
  }

  /**
   * A real-world worry (§10.1): the table pauses (kept across a restart) and the parent gets an
   * alert naming only the seat; the guard has flagged it. No round opens until `resume`.
   */
  private async pause(tableId: string, playthroughId: string, heroId: string): Promise<void> {
    // The parent hears first, and the table stays paused in memory, even if a write below fails.
    this.rounds.set(tableId, { phase: 'paused', playthroughId });
    const [seat] = await this.db
      .select({ seatNo: seats.seatNo })
      .from(seats)
      .where(and(eq(seats.tableId, tableId), eq(seats.heroId, heroId)))
      .catch(() => []);
    this.alerts.kidWorry(seat?.seatNo ?? 0);
    await this.db.update(tables).set({ pausedAt: this.now() }).where(eq(tables.id, tableId));
  }

  /** A grown-up resumes a paused table (the caller checked the family and PIN): a fresh round. */
  async resume(tableId: string): Promise<void> {
    await this.db.update(tables).set({ pausedAt: null }).where(eq(tables.id, tableId));
    if (this.rounds.get(tableId)?.phase === 'paused') this.rounds.delete(tableId);
    this.activeAt.set(tableId, this.now().getTime()); // a grown-up was just here
    this.hub.notify(tableId);
    await this.wake(tableId);
  }

  /** "Extra gentle" when any party kid's parent chose it (§10.1), read each turn so a change counts. */
  private async strictness(playthroughId: string) {
    const [gentle] = await this.db
      .select({ id: heroes.id })
      .from(heroes)
      .innerJoin(kidProfiles, eq(kidProfiles.id, heroes.kidProfileId))
      .where(
        and(eq(heroes.playthroughId, playthroughId), eq(kidProfiles.strictness, 'extra-gentle')),
      )
      .limit(1);
    return gentle ? ('extra-gentle' as const) : ('standard' as const);
  }

  /**
   * The asked heroes' drafts with words, in party order, through the input guardrails: the actions
   * for the DM (with the off-topic ones named), the notes for held-back words, and the first worry.
   * A draft whose check could not run (capped, paused, failed) is dropped, as before F67.
   */
  private async checked(round: Open) {
    const drafts = round.actors.flatMap((heroId) => {
      const text = round.drafts.get(heroId)?.text;
      return text ? [{ heroId, text }] : [];
    });
    const verdicts = await Promise.all(
      drafts.map(
        (d) =>
        this.guard.check(d.text, { category: 'family', kind: 'input', playthroughId: round.playthroughId, heroId: d.heroId }), // prettier-ignore
      ),
    );
    const actions: typeof drafts = [];
    const offTopic: string[] = [];
    const notes: Record<string, KidNote> = {};
    let worry: string | null = null;
    drafts.forEach((d, i) => {
      const g = verdicts[i]!;
      if (g.ok) actions.push(d);
      else if (g.verdict === 'worry') worry ??= d.heroId;
      else if (g.verdict === 'off-topic' && g.stage === 'classifier') {
        actions.push(d); // "yes, and", then steer back: no strike, no note (§10.1)
        offTopic.push(d.heroId);
      } else if (g.verdict) notes[d.heroId] = NOTE[g.verdict];
    });
    return { actions, offTopic, notes, worry: worry as string | null };
  }

  /**
   * The table if it is still in session (not ended, under 12 hours old), with the parent's session
   * time limit (§10.2; read each time, so a change counts): null is off, no settings row the default.
   */
  private async live(tableId: string) {
    const [t] = await this.db
      .select({
        playthroughId: tables.playthroughId,
        status: tables.status,
        startedAt: tables.startedAt,
        pausedAt: tables.pausedAt,
        settings: parentSettings.familyId,
        limitMin: parentSettings.sessionLimitMin,
      })
      .from(tables)
      .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
      .leftJoin(parentSettings, eq(parentSettings.familyId, playthroughs.familyId))
      .where(eq(tables.id, tableId));
    const over =
      t && t.startedAt.getTime() + TABLE_SESSION_HOURS * 3_600_000 <= this.now().getTime();
    return t && t.status !== 'ended' && !over ? t : null;
  }

  /** Time left before the session time limit, from the table's start (DECISIONS 88); null: no limit. */
  private leftMs(t: LiveTable): number | null {
    const limit = t.settings ? t.limitMin : SESSION_LIMIT_DEFAULT;
    return limit === null ? null : t.startedAt.getTime() + limit * 60_000 - this.now().getTime();
  }

  /**
   * Ends the session when its time limit has passed or no one has acted for 30 minutes (§4.7,
   * §10.2): every device gets `table_ended`. A paused table never gets here (it opens no rounds).
   */
  private async ended(tableId: string, t: LiveTable): Promise<boolean> {
    const now = this.now();
    const left = this.leftMs(t);
    const idle = now.getTime() - (this.activeAt.get(tableId) ?? now.getTime());
    if (!(left !== null && left <= 0) && idle < IDLE_END_MINUTES * 60_000) return false;
    const r = this.rounds.get(tableId);
    if (r?.phase === 'open') r.cancel();
    this.rounds.delete(tableId);
    this.activeAt.delete(tableId);
    const mine = await this.db.transaction((tx) =>
      endIn(tx, { id: tableId, playthroughId: t.playthroughId }, now),
    );
    this.hub.notify(tableId);
    if (mine) await this.recaps.write(tableId); // §4.7 step 1: the time limit or 30 idle minutes
    return true;
  }

  /** The names of the seated, standing heroes far behind on rounds acted this session. */
  private async quiet(tableId: string, playthroughId: string): Promise<string[]> {
    const [t] = await this.db.select({ counts: tables.spotlightCounts }).from(tables).where(eq(tables.id, tableId)); // prettier-ignore
    const { members, names } = await this.members(playthroughId, tableId);
    return quietHeroes(t?.counts ?? {}, members).map((id) => names.get(id)!);
  }

  /** One more round acted for each of these heroes (one turn per table at a time: TurnGate). */
  private async counted(tableId: string, acted: string[]): Promise<void> {
    const [t] = await this.db.select({ counts: tables.spotlightCounts }).from(tables).where(eq(tables.id, tableId)); // prettier-ignore
    await this.db
      .update(tables)
      .set({ spotlightCounts: countSpotlight(t?.counts ?? {}, acted) })
      .where(eq(tables.id, tableId));
  }

  /** The party's kid heroes (no companion), whether each has a seat; null before the game exists. */
  private async party(playthroughId: string, tableId: string) {
    const [snap] = await this.db
      .select({ state: gameState.state })
      .from(gameState)
      .where(eq(gameState.playthroughId, playthroughId));
    const state = snap?.state as Pick<GameState, 'finished' | 'heroes' | 'combat'> | undefined;
    // No game yet, or the adventure is over: no more rounds (and no classifier spend on drafts).
    if (!state || state.finished) return null;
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
    const list = (state.heroes ?? []).filter((h) => !companions.has(h.id));
    if (!list.length) return null;
    return {
      heroes: list.map((h) => ({ id: h.id, name: h.name, hp: h.hp, seated: seated.has(h.id) })),
      combat: state.combat ?? null,
    };
  }

  /** Who the round is for: seated heroes still standing (a knocked-out hero sits it out). */
  private async members(playthroughId: string, tableId: string) {
    const party = await this.party(playthroughId, tableId);
    const up = (party?.heroes ?? []).filter((h) => h.seated && h.hp > 0);
    return {
      members: up.map((h) => h.id),
      names: new Map(up.map((h) => [h.id, h.name])),
      combat: party?.combat ?? null,
    };
  }
}
