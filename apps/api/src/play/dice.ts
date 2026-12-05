// A player's 🎲 and the Hero Token reroll (spec §4.2 step 4, §4.6 Roll requests, §4.8), shared by
// the demo and the table's seats: the engine's `roll`, then `resolve_check` when the DM asked for a
// check. The callers check who may roll; the engine checks the rest.
import { ConflictException } from '@nestjs/common';
import type { DemoRollResult } from '@questpal/shared';
import type { GameEvent, Rng } from '@questpal/rules';
import type { PlayRepository } from './play.repository.js';

type Opts = { tableId?: string };

/**
 * Rolls for the hero with `rng` and, if the DM asked for a check, resolves it now. An attack roll
 * waits for the DM's `resolve_attack`. Throws 409 with the engine's code on a refusal.
 */
export async function rollFor(
  play: PlayRepository,
  playthroughId: string,
  heroId: string,
  rng: Rng,
  opts: Opts = {},
): Promise<DemoRollResult> {
  const { state } = await play.load(playthroughId);
  const check = state.pendingChecks[heroId];
  // Rolled but never resolved (a crash between the two): resolve that roll, never a new one.
  let rolled: { rollId: string; dice: number[]; d20: number } | null = check?.rollId
    ? { rollId: check.rollId, ...state.rolls[check.rollId]! }
    : null;
  if (!rolled) {
    const r = await play.apply(playthroughId, { type: 'roll', heroId }, rng, opts);
    if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
    rolled = r.events.find((e) => e.type === 'rolled')!;
  }
  const { rollId, dice, d20 } = rolled;
  if (!check) return { rollId, dice, d20, check: null };
  const r = await play.apply(playthroughId, { type: 'resolve_check', heroId, rollId }, rng, opts);
  if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
  return { rollId, dice, d20, check: checkOf(r.events) };
}

/** A Hero Token rerolls the last failed check, until the story moves on (DECISIONS 34). */
export async function rerollFor(
  play: PlayRepository,
  playthroughId: string,
  heroId: string,
  rng: Rng,
  opts: Opts = {},
): Promise<DemoRollResult> {
  const { state } = await play.load(playthroughId);
  // A check still waiting is rolled with the 🎲 button, not a token.
  // The engine rerolls the hero's unused attack roll before a failed check, so refuse rather
  // than spend the token on the wrong roll.
  const c = state.combat;
  const attack = c && c.order[c.turn] === heroId && c.attackRollId ? state.rolls[c.attackRollId] : undefined; // prettier-ignore
  if (state.pendingChecks[heroId] || !state.lastFailed[heroId] || (attack && !attack.used))
    throw new ConflictException({ error: 'nothing_to_reroll' });
  const r = await play.apply(playthroughId, { type: 'spend_token', heroId, use: 'reroll' }, rng, opts); // prettier-ignore
  if ('rejected' in r) throw new ConflictException({ error: r.rejected, message: r.reason });
  const rerolled = r.events.find((e) => e.type === 'rerolled')!;
  return { rollId: rerolled.rollId, dice: rerolled.dice, d20: rerolled.d20, check: checkOf(r.events) }; // prettier-ignore
}

/**
 * Real dice (§10.4 per-kid setting): the kid's own d20 stands in for the server's. With advantage
 * the engine asks twice and gets the same number: the device tells the kid to roll two and pick the
 * higher one. Any other die (a d6 for damage) is still the server's.
 */
export const realD20 =
  (d20: number, rng: Rng): Rng =>
  (sides) =>
    sides === 20 ? d20 : rng(sides);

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
