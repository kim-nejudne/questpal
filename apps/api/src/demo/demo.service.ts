// Guest demo sessions (spec §4.2, §9.6): one guest session, one playthrough of a demo one-shot with
// the visitor's hero and an AI companion, restored from the server by the signed cookie.
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  Campaign,
  COMPANION_FOR,
  DEMO_ONE_SHOT_IDS,
  projectGame,
  type DemoSessionView,
  type StartDemoSession,
  type TurnChoice,
} from '@questpal/shared';
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import {
  campaigns,
  campaignVersions,
  guestSessions,
  heroes,
  playthroughs,
  turns,
} from '../db/schema.js';
import { PlayRepository, type TurnAction } from '../play/play.repository.js';
import { TurnGate } from '../turns/turn-gate.js';
import { GUEST_COOKIE_MAX_AGE_MS } from './guest-cookie.js';

@Injectable()
export class DemoService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PlayRepository) private readonly play: PlayRepository,
    @Inject(TurnGate) private readonly gate: TurnGate,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  /**
   * Starts a session; returns its id (for the cookie) and its first view. Turnstile, the 3-a-day and
   * ≤8-concurrent limits are F32's. SPEC-QUESTION: §4.2 also checks caps at start; here the first
   * turn's reservation refuses instead, before any call is made (DECISIONS 45).
   */
  async start(
    body: StartDemoSession,
    userAgent: string | undefined,
  ): Promise<{ guestId: string; view: DemoSessionView }> {
    const version = await this.demoVersion(body.oneShotId);
    const campaign = Campaign.parse(version.json);
    const companion = COMPANION_FOR[body.archetype];
    const themed = (a: string) => campaign.archetypes.find((x) => x.archetype === a)?.themedName;
    const heroName = themed(body.archetype);
    const companionName = themed(companion);
    if (!heroName || !companionName) throw new NotFoundException({ error: 'unknown_hero' });

    const [guest] = await this.db
      .insert(guestSessions)
      .values({
        oneShotId: body.oneShotId,
        ageGroup: body.ageGroup,
        // §9.6: the device is kept only as mobile or desktop.
        deviceClass: /Mobi|Android|iPhone|iPad/i.test(userAgent ?? '') ? 'mobile' : 'desktop',
      })
      .returning({ id: guestSessions.id });
    const guestId = guest!.id;
    try {
      await this.play.create({
        campaignVersionId: version.id,
        ageGroup: body.ageGroup,
        guestSessionId: guestId,
        heroes: [
          // SPEC-QUESTION: the new name has only the Zod limits so far; F33 runs the code layer and
          // classifier on it first, falling back to the themed name (DECISIONS 45).
          { name: body.name ?? heroName, archetype: body.archetype },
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

  /** The session's transcript, projected state and whether a turn is running; null if none. */
  async view(guestId: string): Promise<DemoSessionView | null> {
    // The cookie's max-age is the browser's side; a replayed old cookie is refused here too.
    const since = new Date(this.now().getTime() - GUEST_COOKIE_MAX_AGE_MS);
    const [p] = await this.db
      .select({ id: playthroughs.id })
      .from(playthroughs)
      .innerJoin(guestSessions, eq(guestSessions.id, playthroughs.guestSessionId))
      .where(and(eq(guestSessions.id, guestId), gt(guestSessions.createdAt, since)));
    if (!p) return null;
    const party = await this.db
      .select({ id: heroes.id, isCompanion: heroes.isCompanion })
      .from(heroes)
      .where(eq(heroes.playthroughId, p.id));
    const { state } = await this.play.load(p.id);
    // SPEC-QUESTION: F34 must keep retracted replies out of `turns.narration`; this replays it as stored.
    const rows = await this.db
      .select({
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
      state: projectGame(state),
      transcript: rows.map((r) => ({
        round: r.round,
        actions: r.actions as TurnAction[],
        narration: r.narration ?? '',
        choices: (r.choices as TurnChoice[] | null) ?? [],
      })),
      turnInFlight: this.gate.busy(p.id),
    };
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
