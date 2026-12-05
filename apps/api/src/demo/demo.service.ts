// Guest demo sessions (spec §4.2, §9.6): one guest session, one playthrough of a demo one-shot with
// the visitor's hero and an AI companion, restored from the server by the signed cookie.
import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { GameEvent, Rng } from '@questpal/rules';
import {
  Campaign,
  COMPANION_FOR,
  DEMO_ONE_SHOT_IDS,
  DEMO_TURN_CAP,
  projectGame,
  skinFor,
  SNACK_BREAK,
  ThemeId,
  TRY_TEXT,
  type DemoOneShotCard,
  type DemoRoll,
  type DemoEndView,
  type DemoRollResult,
  type AdminDemoSession,
  type DemoExport,
  type DemoSessionView,
  type DemoStatus,
  type DemoTraceView,
  type DemoTurn,
  type StartDemoSession,
  type TurnChoice,
  type TurnStreamEvent,
} from '@questpal/shared';
import { and, asc, count, desc, eq, gt, isNull, sql, type AnyColumn } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  campaigns,
  campaignVersions,
  guestSessions,
  heroes,
  llmCalls,
  playthroughs,
  turns,
} from '../db/schema.js';
import { FlagsService } from '../flags/flags.service.js';
import type { Verdict } from '../guardrails/code-layer.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { CLOSING_SCENE, redirectText, STRIKES, STRIKES_TO_END } from '../guardrails/redirects.js';
import { PlayRepository, type TurnAction } from '../play/play.repository.js';
import { CAPS } from '../spend/caps.js';
import { SpendService } from '../spend/spend.service.js';
import { TurnGate } from '../turns/turn-gate.js';
import { RNG, TurnService } from '../turns/turn.service.js';
import { GUEST_COOKIE_MAX_AGE_MS } from './guest-cookie.js';
import { DemoLimits } from './limits.js';
import { demoRecap } from './recap.js';
import { demoTrace } from './trace.js';
import { TurnstileService } from './turnstile.js';

/**
 * Kept back for the closing call: once a session has spent $0.30 minus this, its next turn is the
 * closing scene. About one worst-case Sonnet call (DECISIONS 46).
 */
export const CLOSING_RESERVE_USD = 0.05;

@Injectable()
export class DemoService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PlayRepository) private readonly play: PlayRepository,
    @Inject(TurnGate) private readonly gate: TurnGate,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(TurnService) private readonly turnService: TurnService,
    @Inject(RNG) private readonly rng: Rng,
    @Inject(SpendService) private readonly spend: SpendService,
    @Inject(DemoLimits) private readonly limits: DemoLimits,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
    @Inject(InputGuard) private readonly guard: InputGuard,
    @Inject(FlagsService) private readonly flags: FlagsService,
  ) {}

  /** Theme pick (`/demo`): each demo one-shot that exists here, public fields only (DECISIONS 49). */
  // shortcut: no rate limit (one spend sum and ≤3 campaign reads a call, no model call); add a
  // per-IP window here if the list's load ever shows up.
  async oneShots(): Promise<DemoOneShotCard[]> {
    await this.refuseIfCapped();
    const cards: DemoOneShotCard[] = [];
    for (const id of DEMO_ONE_SHOT_IDS) {
      const version = await this.demoVersion(id).catch((err: unknown) => {
        if (err instanceof NotFoundException) return null;
        throw err;
      });
      if (!version) continue;
      const { meta, archetypes } = Campaign.parse(version.json);
      const theme = ThemeId.safeParse(meta.themeId);
      cards.push({
        id,
        title: meta.title,
        hook: meta.summary.public,
        skin: theme.success ? skinFor(theme.data) : 'fantasy',
        heroes: archetypes.map((a) => ({
          archetype: a.archetype,
          name: a.themedName,
          description: a.public.description,
          stats: a.stats,
          hp: a.hp,
          move: { name: a.moves[0]!.name, description: a.moves[0]!.public.description },
        })),
      });
    }
    return cards;
  }

  /**
   * Starts a session; returns its id (for the cookie) and its first view. A demo budget that can't
   * pay for one call is paused (DECISIONS 49). Then Turnstile, and the per-IP and concurrency limits
   * as the guest row goes in (DECISIONS 54).
   */
  async start(
    body: StartDemoSession,
    userAgent: string | undefined,
    ip: string,
  ): Promise<{ guestId: string; view: DemoSessionView }> {
    await this.refuseIfCapped();
    const passed = await this.turnstile.verify(body.turnstileToken).catch(() => {
      throw new ServiceUnavailableException({ error: 'snack_break', message: SNACK_BREAK });
    });
    if (!passed) throw new ForbiddenException({ error: 'turnstile_failed' });
    const version = await this.demoVersion(body.oneShotId);
    const campaign = Campaign.parse(version.json);
    const companion = COMPANION_FOR[body.archetype];
    const themed = (a: string) => campaign.archetypes.find((x) => x.archetype === a)?.themedName;
    const heroName = themed(body.archetype);
    const companionName = themed(companion);
    if (!heroName || !companionName) throw new NotFoundException({ error: 'unknown_hero' });

    const guestId = await this.limits.admit({
      oneShotId: body.oneShotId,
      ageGroup: body.ageGroup,
      ipHash: await this.limits.ipHash(ip),
      // §9.6: the device is kept only as mobile or desktop.
      deviceClass: /Mobi|Android|iPhone|iPad/i.test(userAgent ?? '') ? 'mobile' : 'desktop',
    });
    try {
      // A new name passes the guardrails or the hero keeps its themed one: no strike (DECISIONS 55).
      const named =
        body.name !== undefined &&
        (await this.guard.check(body.name, { category: 'demo', sessionId: guestId, kind: 'name' })).ok; // prettier-ignore
      await this.play.create({
        campaignVersionId: version.id,
        ageGroup: body.ageGroup,
        guestSessionId: guestId,
        heroes: [
          { name: named ? body.name! : heroName, archetype: body.archetype },
          { name: companionName, archetype: companion, isCompanion: true },
        ],
      });
    } catch (err) {
      // No half-made session: the guest row goes if its playthrough could not be created.
      await this.db.delete(guestSessions).where(eq(guestSessions.id, guestId));
      throw err;
    }
    return { guestId, view: (await this.view(guestId))! };
  }

  /**
   * For `/demo/paused` (§9.5): open, or when the demo returns. Anything that isn't the daily or
   * monthly cap (a switch, an outage, the lifetime cap, not configured) says "soon".
   */
  async status(): Promise<DemoStatus> {
    if (!this.turnstile.configured || !(await this.flags.isEnabled('demo_enabled')))
      return { open: false, returns: 'soon' };
    // Lifetime, then monthly, then daily: the longest wait wins when several are hit.
    const cap = await this.spend.categoryCapFor('demo', CLOSING_RESERVE_USD);
    if (!cap) return { open: true };
    return { open: false, returns: cap === 'daily' ? 'tomorrow' : cap === 'monthly' ? 'next_month' : 'soon' }; // prettier-ignore
  }

  /**
   * /admin's export list (§9.5): the newest 20 sessions that ended inside the guest window (24 h, the
   * same one `find` reads) with no strike, so a public replay never holds a blocked line's redirect.
   */
  async finished(): Promise<AdminDemoSession[]> {
    const since = new Date(this.now().getTime() - GUEST_COOKIE_MAX_AGE_MS);
    const rows = await this.db
      .select({
        id: guestSessions.id,
        oneShotId: guestSessions.oneShotId,
        endedAt: guestSessions.lastActiveAt,
        turns: guestSessions.turnsUsed,
      })
      .from(guestSessions)
      .where(
        and(
          eq(guestSessions.status, 'ended'),
          gt(guestSessions.createdAt, since),
          eq(guestSessions.strikes, 0),
        ),
      )
      .orderBy(desc(guestSessions.lastActiveAt))
      .limit(20);
    return rows.map((r) => ({ ...r, endedAt: r.endedAt.toISOString() }));
  }

  /** What /admin builds a replay file from: a finished session's view and trace; null otherwise. */
  async exportSession(id: string): Promise<DemoExport | null> {
    const view = await this.view(id);
    if (!view?.ended) return null;
    const trace = (await this.trace(id))!;
    return trace.strikes > 0 ? null : { view, trace };
  }

  /** The session's transcript, projected state and whether a turn is running; null if none. */
  async view(guestId: string): Promise<DemoSessionView | null> {
    const p = await this.find(guestId);
    if (!p) return null;
    const party = await this.db
      .select({ id: heroes.id, isCompanion: heroes.isCompanion })
      .from(heroes)
      .where(eq(heroes.playthroughId, p.id));
    const { state } = await this.play.load(p.id);
    // Stored narration is checked text or our redirect: a retracted reply is never stored (DECISIONS 56).
    const rows = await this.db
      .select({
        turnId: turns.id,
        round: turns.roundNo,
        actions: turns.actions,
        narration: turns.narration,
        choices: turns.choices,
      })
      .from(turns)
      .where(eq(turns.playthroughId, p.id))
      .orderBy(asc(turns.roundNo), asc(turns.createdAt), asc(turns.id));
    return {
      heroId: party.find((h) => !h.isCompanion)!.id,
      companionId: party.find((h) => h.isCompanion)!.id,
      ageGroup: p.ageGroup,
      state: projectGame(state),
      transcript: rows.map((r) => ({
        turnId: r.turnId,
        round: r.round,
        actions: r.actions as TurnAction[],
        narration: r.narration ?? '',
        choices: (r.choices as TurnChoice[] | null) ?? [],
      })),
      turnInFlight: this.gate.busy(p.id),
      ended: p.status === 'ended' || state.finished,
    };
  }

  /**
   * The end card (§4.2 step 6): the recap and the session's numbers. Null with no session; 409
   * `not_ended` while the adventure still runs. Tool calls and rejections are the DM calls' of stored
   * turns; the cost is the session's ledger, the same sum the $0.30 cap reads.
   */
  async end(guestId: string): Promise<Omit<DemoEndView, 'playsLeft'> | null> {
    const view = await this.view(guestId);
    if (!view) return null;
    if (!view.ended) throw new ConflictException({ error: 'not_ended' });
    const p = (await this.find(guestId))!;
    const length = (col: AnyColumn) =>
      sql<number>`coalesce(sum(case when jsonb_typeof(${col}) = 'array' then jsonb_array_length(${col}) else 0 end), 0)::int`;
    const [calls] = await this.db
      .select({ toolCalls: length(llmCalls.toolCalls), rejections: length(llmCalls.rejections) })
      .from(llmCalls)
      .innerJoin(turns, eq(turns.id, llmCalls.turnId))
      .where(and(eq(turns.playthroughId, p.id), eq(llmCalls.purpose, 'dm')));
    return {
      title: view.state.campaign.meta.title,
      themeId: view.state.campaign.meta.themeId,
      recap: demoRecap(view.state, view.heroId, view.companionId),
      stats: {
        turns: view.transcript.length,
        toolCalls: calls!.toolCalls,
        rejections: calls!.rejections,
        // Every purpose (classifier, checks, summaries): above the traces' sum by design (§9.3).
        costUsd: await this.spend.sessionSpent(guestId),
      },
    };
  }

  /** The 🔧 panel (§9.2): the stored turns' traces, the session's cost and its strikes; null if none. */
  async trace(guestId: string): Promise<DemoTraceView | null> {
    const p = await this.find(guestId);
    if (!p) return null;
    const party = await this.db
      .select({ id: heroes.id })
      .from(heroes)
      .where(eq(heroes.playthroughId, p.id));
    return {
      turns: await demoTrace(this.db, p.id, new Set(party.map((h) => h.id))),
      costUsd: await this.spend.sessionSpent(guestId),
      strikes: p.strikes,
      strikesToEnd: STRIKES_TO_END,
    };
  }

  /**
   * Plays one turn of the session, streaming it through `emit` (§7.13). Refusals before anything
   * streamed are thrown as HTTP errors; after that, a failure is an `error` event. The 20th turn, or
   * the session's spend reaching the closing reserve, is the closing scene (DECISIONS 46).
   */
  async turn(
    guestId: string,
    body: DemoTurn,
    emit: (event: TurnStreamEvent) => void,
    ip: string,
  ): Promise<void> {
    const found = await this.find(guestId);
    if (!found) throw new NotFoundException({ error: 'no_session' });
    if (!this.gate.enter(found.id)) throw new ConflictException({ error: 'turn_in_flight' });
    try {
      // Read again inside the gate: a turn that just finished may have ended the session.
      const p = (await this.find(guestId))!;
      const { state } = await this.play.load(p.id);
      const stored = await this.storedTurns(p.id);
      // The turn count also stops a session whose closing turn was stored but not yet marked.
      if (p.status === 'ended' || state.finished || stored.count >= DEMO_TURN_CAP)
        throw new ConflictException({ error: 'adventure_over' });
      // turns_used runs one ahead of the stored turns while a turn runs. Ahead with the gate free:
      // a restart cut that turn off (§9.3). Say so once; the visitor's Retry plays it.
      if (p.turnsUsed > stored.count) {
        await this.setTurnsUsed(guestId, stored.count);
        throw new ServiceUnavailableException({ error: 'snack_break', message: SNACK_BREAK });
      }
      const { heroId } = p;
      let text = body.text;
      if (body.choice !== undefined) {
        text = stored.lastChoices[body.choice]?.text;
        if (!text) throw new HttpException({ error: 'unknown_choice' }, 400);
      }
      if (!text && stored.count > 0) throw new HttpException({ error: 'action_required' }, 400);
      // Counted only when the turn will run: a refused or double-tapped one costs nothing. A turn
      // that fails later still counts, as its calls may have cost something (DECISIONS 54).
      // A blocked input counts too: its classifier call costs money (DECISIONS 55).
      this.limits.takeTurn(guestId, await this.limits.ipHash(ip));
      // Typed text only (taps send the DM's own words): blocked text never reaches the DM or a
      // text column (§7.10). The classifier failing lets nothing through.
      // The Try chip's fixed text is ours: it must reach the DM, so the engine can refuse it (§9.2).
      if (body.text !== undefined && body.text !== TRY_TEXT) {
        const g = await this.guard.check(body.text, { category: 'demo', sessionId: guestId, kind: 'input' }); // prettier-ignore
        if (!g.ok) {
          if (g.verdict) return await this.redirect(guestId, g.verdict, stored.lastChoices, emit);
          if (g.reason === 'capped' && g.cap === 'session') {
            // As when the cap refuses the DM: our closing scene ends the session.
            await this.setTurnsUsed(guestId, stored.count + 1, true);
            return await this.closeWithoutModel(p.id, [], emit);
          }
          if (g.reason === 'error')
            throw new ServiceUnavailableException({ error: 'snack_break', message: SNACK_BREAK });
          throw new ServiceUnavailableException({ paused: true });
        }
      }

      const closing =
        stored.count + 1 >= DEMO_TURN_CAP ||
        (await this.spend.sessionSpent(guestId)) >= CAPS.demo.perSession! - CLOSING_RESERVE_USD;
      await this.setTurnsUsed(guestId, stored.count + 1);
      let streamed = false;
      // Counted (and ended) as soon as `done` is sent, before the rolling summary folds, so a
      // reload right after it already restores `ended`.
      let counted: Promise<void> | undefined;
      const out = (e: TurnStreamEvent) => {
        streamed = true;
        if (e.type === 'done') {
          counted = this.setTurnsUsed(guestId, stored.count + 1, e.ended === true);
          counted.catch(() => {}); // awaited below; this only keeps it from going unhandled
        }
        emit(e);
      };
      const result = await this.turnService
        .run(p.id, text ? [{ heroId, text }] : [], {
          mode: 'demo',
          sessionId: guestId,
          closing,
          // Fake mode only: the Try chip's DM asks the engine for 1000 gold (live ignores this).
          scenario: closing ? 'demo-closing' : body.text === TRY_TEXT ? 'demo-try' : 'demo',
          ...(body.text !== undefined &&
            body.text !== TRY_TEXT && { safetyVerdict: 'ok' as const }),
          emit: out,
        })
        .catch(async (err: unknown) => {
          // Not a restart: the visitor already gets the error, so don't answer snack break twice.
          await this.setTurnsUsed(guestId, stored.count);
          throw err;
        });
      if (result.ok) {
        await (counted ?? this.setTurnsUsed(guestId, stored.count + 1, result.ended));
        return;
      }
      if (result.reason === 'capped' && result.cap === 'session') {
        // The cap refused even the closing call: the closing scene is ours, not the model's.
        await this.closeWithoutModel(p.id, text ? [{ heroId, text }] : [], out);
        await counted;
        return;
      }
      await this.setTurnsUsed(guestId, stored.count);
      const paused = result.reason !== 'error';
      if (streamed)
        emit({
          type: 'error',
          error: paused ? 'paused' : 'snack_break',
          message: paused ? 'The demo is resting right now.' : SNACK_BREAK,
        });
      else if (result.reason === 'finished')
        throw new ConflictException({ error: 'adventure_over' });
      else if (paused) throw new ServiceUnavailableException({ paused: true });
      else throw new ServiceUnavailableException({ error: 'snack_break', message: SNACK_BREAK });
    } finally {
      this.gate.leave(found.id);
    }
  }

  /**
   * The 🎲 button: rolls for the visitor's hero with the server's dice and, if the DM asked for a
   * check, resolves it now (§4.2 step 4). An attack roll waits for the DM's `resolve_attack`.
   * `reroll` spends a Hero Token on the last failed check instead (§4.8).
   */
  async roll(guestId: string, body: DemoRoll = {}): Promise<DemoRollResult> {
    const p = await this.find(guestId);
    if (!p) throw new NotFoundException({ error: 'no_session' });
    // The gate also keeps a double tap from rolling twice.
    if (!this.gate.enter(p.id)) throw new ConflictException({ error: 'turn_in_flight' });
    try {
      return await (body.reroll ? this.rerollFor(p) : this.rollFor(p));
    } finally {
      this.gate.leave(p.id);
    }
  }

  private async rollFor(p: {
    id: string;
    status: string;
    heroId: string;
  }): Promise<DemoRollResult> {
    const { state } = await this.play.load(p.id);
    if (p.status === 'ended' || state.finished)
      throw new ConflictException({ error: 'adventure_over' });
    const check = state.pendingChecks[p.heroId];
    // Rolled but never resolved (a crash between the two): resolve that roll, never a new one.
    let rolled: { rollId: string; dice: number[]; d20: number } | null = check?.rollId
      ? { rollId: check.rollId, ...state.rolls[check.rollId]! }
      : null;
    if (!rolled) {
      const r = await this.play.apply(p.id, { type: 'roll', heroId: p.heroId }, this.rng);
      if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
      rolled = r.events.find((e) => e.type === 'rolled')!;
    }
    const { rollId, dice, d20 } = rolled;
    if (!check) return { rollId, dice, d20, check: null };
    const r = await this.play.apply(p.id, { type: 'resolve_check', heroId: p.heroId, rollId }, this.rng); // prettier-ignore
    if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
    return { rollId, dice, d20, check: checkOf(r.events) };
  }

  /** A Hero Token rerolls the last failed check, until the story moves on (DECISIONS 34). */
  private async rerollFor(p: {
    id: string;
    status: string;
    heroId: string;
  }): Promise<DemoRollResult> {
    const { state } = await this.play.load(p.id);
    if (p.status === 'ended' || state.finished)
      throw new ConflictException({ error: 'adventure_over' });
    // A check still waiting is rolled with the 🎲 button, not a token.
    // The engine rerolls the hero's unused attack roll before a failed check, so refuse rather
    // than spend the token on the wrong roll.
    const c = state.combat;
    const attack = c && c.order[c.turn] === p.heroId && c.attackRollId ? state.rolls[c.attackRollId] : undefined; // prettier-ignore
    if (state.pendingChecks[p.heroId] || !state.lastFailed[p.heroId] || (attack && !attack.used))
      throw new ConflictException({ error: 'nothing_to_reroll' });
    const r = await this.play.apply(p.id, { type: 'spend_token', heroId: p.heroId, use: 'reroll' }, this.rng); // prettier-ignore
    if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
    const rerolled = r.events.find((e) => e.type === 'rerolled')!;
    return { rollId: rerolled.rollId, dice: rerolled.dice, d20: rerolled.d20, check: checkOf(r.events) }; // prettier-ignore
  }

  /** The active session (not older than the cookie's 24 h), its playthrough and the visitor's hero. */
  private async find(guestId: string) {
    // The cookie's max-age is the browser's side; a replayed old cookie is refused here too.
    const since = new Date(this.now().getTime() - GUEST_COOKIE_MAX_AGE_MS);
    const [p] = await this.db
      .select({
        id: playthroughs.id,
        status: guestSessions.status,
        turnsUsed: guestSessions.turnsUsed,
        ageGroup: guestSessions.ageGroup,
        strikes: guestSessions.strikes,
        heroId: heroes.id,
      })
      .from(playthroughs)
      .innerJoin(guestSessions, eq(guestSessions.id, playthroughs.guestSessionId))
      .innerJoin(
        heroes,
        and(eq(heroes.playthroughId, playthroughs.id), eq(heroes.isCompanion, false)),
      )
      .where(and(eq(guestSessions.id, guestId), gt(guestSessions.createdAt, since)));
    return p ?? null;
  }

  private async storedTurns(playthroughId: string) {
    const [n] = await this.db
      .select({ n: count() })
      .from(turns)
      .where(eq(turns.playthroughId, playthroughId));
    const [last] = await this.db
      .select({ choices: turns.choices })
      .from(turns)
      .where(eq(turns.playthroughId, playthroughId))
      .orderBy(desc(turns.roundNo), desc(turns.createdAt), desc(turns.id))
      .limit(1);
    return { count: n!.n, lastChoices: (last?.choices as TurnChoice[] | null) ?? [] };
  }

  private async setTurnsUsed(guestId: string, turnsUsed: number, ended = false): Promise<void> {
    await this.db
      .update(guestSessions)
      .set({ turnsUsed, lastActiveAt: this.now(), ...(ended && { status: 'ended' as const }) })
      .where(eq(guestSessions.id, guestId));
  }

  /**
   * A blocked input: our in-character redirect, a strike for misuse, and the session's graceful end
   * at the 3rd (§9.4). No turn row and no DM call; the last turn's choices stay on offer.
   */
  private async redirect(
    guestId: string,
    verdict: Exclude<Verdict, 'ok'>,
    choices: TurnChoice[],
    emit: (event: TurnStreamEvent) => void,
  ): Promise<void> {
    let strikes = 0;
    if (STRIKES[verdict]) {
      const [row] = await this.db
        .update(guestSessions)
        .set({
          strikes: sql`${guestSessions.strikes} + 1`,
          status: sql`case when ${guestSessions.strikes} + 1 >= ${STRIKES_TO_END} then 'ended' else ${guestSessions.status} end`, // prettier-ignore
          lastActiveAt: this.now(),
        })
        .where(eq(guestSessions.id, guestId))
        .returning({ strikes: guestSessions.strikes });
      strikes = row!.strikes;
    }
    const ended = strikes >= STRIKES_TO_END;
    emit({
      type: 'redirect',
      message: redirectText(verdict, strikes),
      choices: ended ? [] : choices,
      ...(ended && { ended: true as const }),
    });
  }

  /** The fixed closing scene, stored as the session's last turn and streamed like one. */
  private async closeWithoutModel(
    playthroughId: string,
    actions: { heroId: string; text: string }[],
    emit: (event: TurnStreamEvent) => void,
  ): Promise<void> {
    const { state } = await this.play.load(playthroughId);
    const turnId = randomUUID();
    await this.play.insertTurn({
      id: turnId,
      playthroughId,
      roundNo: state.round,
      mode: 'party',
      actions,
      narration: CLOSING_SCENE,
      choices: [],
    });
    emit({ type: 'narration', text: CLOSING_SCENE });
    emit({ type: 'state', state: projectGame(state) });
    emit({ type: 'done', turnId, choices: [], next: { mode: 'party', heroIds: [] }, ended: true });
  }

  /**
   * §4.2/§9.5: a demo budget (lifetime, month or day) that can't pay for one more call is paused, and
   * so is a production demo without TURNSTILE_SECRET_KEY ("not configured").
   */
  private async refuseIfCapped(): Promise<void> {
    if (!this.turnstile.configured) throw new ServiceUnavailableException({ paused: true });
    if (await this.spend.categoryCapFor('demo', CLOSING_RESERVE_USD))
      throw new ServiceUnavailableException({ paused: true });
  }

  /** The newest version of an allowed, approved library one-shot (never chosen by status alone). */
  private async demoVersion(oneShotId: string): Promise<{ id: string; json: unknown }> {
    const allowed = (DEMO_ONE_SHOT_IDS as readonly string[]).includes(oneShotId);
    const [row] = allowed
      ? await this.db
          .select({ id: campaignVersions.id, json: campaignVersions.json })
          .from(campaignVersions)
          .innerJoin(campaigns, eq(campaigns.id, campaignVersions.campaignId))
          .where(
            and(
              eq(campaigns.slug, oneShotId),
              eq(campaigns.status, 'approved'),
              isNull(campaigns.familyId),
            ),
          )
          .orderBy(desc(campaignVersions.version))
          .limit(1)
      : [];
    if (!row) throw new NotFoundException({ error: 'unknown_one_shot' });
    return row;
  }
}

/** The roll card's numbers from the engine's `check_resolved` event. */
function checkOf(events: GameEvent[]): NonNullable<DemoRollResult['check']> {
  const res = events.find((e) => e.type === 'check_resolved');
  if (
    res?.type !== 'check_resolved' ||
    res.d20 === null ||
    res.total === null ||
    res.target === null
  )
    throw new Error('check without a roll');
  const { stat, total, target, success, natural } = res;
  return { stat, bonus: total - res.d20, total, target, success, natural };
}
