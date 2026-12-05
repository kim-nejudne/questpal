// A seat's device actions (spec §4.6 Roll requests and Device actions, §7.5, F63): the 🎲 (on
// screen, or the number a kid rolled on real dice), the Hero Token reroll, and 🧪 potion, ⭐ token
// (advantage) and 🛡️ Shield Up. They go straight to the rules engine, never through the DM. The hero
// comes from the seat token; the round says when (DECISIONS 83).
import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { DemoRollResult, SeatDevice, SeatLevelUp, SeatRoll } from '@questpal/shared';
import type { Command, Rng } from '@questpal/rules';
import { realD20, rerollFor, rollFor } from '../play/dice.js';
import { PlayRepository } from '../play/play.repository.js';
import { RNG } from '../turns/turn.service.js';
import { NOT_YOUR_TURN, RoundService } from './rounds.js';
import { TablesService, type SeatSession } from './tables.js';

export const NOT_IN_ROUND = 'not_in_round';
export const REAL_DICE_ON = 'real_dice_on';
export const REAL_DICE_OFF = 'real_dice_off';

@Injectable()
export class SeatActions {
  /** Heroes with an action in flight: a double tap never drinks two potions. */
  private readonly busy = new Set<string>();
  private readonly logger = new Logger(SeatActions.name);

  constructor(
    @Inject(PlayRepository) private readonly play: PlayRepository,
    @Inject(RoundService) private readonly rounds: RoundService,
    @Inject(TablesService) private readonly tables: TablesService,
    @Inject(RNG) private readonly rng: Rng,
  ) {}

  /**
   * The 🎲 for the DM's check (or the token reroll of a failed one): while a round is open, not while
   * the DM writes. With real dice on, the kid's number is required; with it off, it is refused.
   */
  async roll(seat: SeatSession, body: SeatRoll): Promise<DemoRollResult> {
    const heroId = this.hero(seat);
    const playthroughId = this.rounds.playing(seat.tableId, heroId);
    if (!playthroughId) throw new ConflictException({ error: NOT_IN_ROUND });
    const { realDice } = await this.tables.kidSettings(seat);
    if (realDice && body.d20 === undefined) throw new ConflictException({ error: REAL_DICE_ON });
    if (!realDice && body.d20 !== undefined) throw new ConflictException({ error: REAL_DICE_OFF });
    const rng = body.d20 === undefined ? this.rng : realD20(body.d20, this.rng);
    return this.once(heroId, () => {
      // Checked again with the action: the round may have gone to the DM during the await above.
      if (!this.rounds.playing(seat.tableId, heroId)) throw new ConflictException({ error: NOT_IN_ROUND }); // prettier-ignore
      const opts = { tableId: seat.tableId };
      return body.reroll
        ? rerollFor(this.play, playthroughId, heroId, rng, opts)
        : rollFor(this.play, playthroughId, heroId, rng, opts);
    });
  }

  /** 🧪 potion, ⭐ token (advantage on the hero's next roll) or 🛡️ Shield Up, on the hero's turn. */
  async device(seat: SeatSession, body: SeatDevice): Promise<void> {
    const heroId = this.hero(seat);
    const playthroughId = this.rounds.playing(seat.tableId, heroId, true);
    if (!playthroughId) throw new ConflictException({ error: NOT_YOUR_TURN });
    const command: Command =
      body.action === 'potion'
        ? { type: 'drink_potion', heroId }
        : body.action === 'token'
          ? { type: 'spend_token', heroId, use: 'advantage' }
          : { type: 'arm_shield_up', heroId };
    await this.once(heroId, async () => {
      if (!this.rounds.playing(seat.tableId, heroId, true)) throw new ConflictException({ error: NOT_YOUR_TURN }); // prettier-ignore
      const r = await this.play.apply(playthroughId, command, this.rng, { tableId: seat.tableId });
      if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
    });
    // A potion in a fight is the hero's turn (the engine moved the order on). The action is done
    // either way: a failed refresh leaves the round as it was, for its 60 s.
    await this.rounds.refresh(seat.tableId).catch((e: Error) => this.logger.warn(`Round refresh for table ${seat.tableId} failed: ${e.name}`)); // prettier-ignore
  }

  /**
   * The chapter-end level-up choice (F65, §4.6): whenever a round is open, also off the hero's turn or
   * knocked out (it changes the sheet, not the round), never while the DM writes. The engine refuses
   * a hero with no choice owed (`no_level_up`) or a move that isn't once per rest. DECISIONS 85.
   */
  async levelUp(seat: SeatSession, body: SeatLevelUp): Promise<void> {
    const heroId = this.hero(seat);
    const command: Command = { type: 'choose_level_up', heroId, choice: body.choice };
    await this.once(heroId, async () => {
      const playthroughId = this.rounds.between(seat.tableId);
      if (!playthroughId) throw new ConflictException({ error: NOT_IN_ROUND });
      const r = await this.play.apply(playthroughId, command, this.rng, { tableId: seat.tableId });
      if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
    });
  }

  private hero(seat: SeatSession): string {
    if (!seat.heroId) throw new ConflictException({ error: 'no_hero' });
    return seat.heroId;
  }

  private async once<T>(heroId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(heroId)) throw new ConflictException({ error: 'action_in_flight' });
    this.busy.add(heroId);
    try {
      return await fn();
    } finally {
      this.busy.delete(heroId);
    }
  }
}
