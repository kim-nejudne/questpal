// Whom a table round asks (spec §4.6 Combat, §8 Spotlight hints, F62; DECISIONS 82). Pure.
import type { RoundMode } from '@questpal/shared';
import type { EndTurnInput } from '../dm/tools.js';

export type Asked = { mode: RoundMode; actors: string[] };

/**
 * In a fight, the hero whose turn it is: the first seated, standing hero from the engine's turn on
 * in its fixed order (a monster's or a companion's turn goes to the next device, whose DM call plays
 * them first). Otherwise the heroes the DM's `end_turn` put in the spotlight, else everyone.
 * `members` are the seated, standing heroes in party order.
 */
export function whoActs(
  combat: { order: string[]; turn: number } | null,
  members: string[],
  next?: EndTurnInput['next'],
): Asked {
  const n = combat?.order.length ?? 0;
  for (let i = 0; i < n; i++) {
    const id = combat!.order[(Math.max(combat!.turn, 0) + i) % n]!;
    if (members.includes(id)) return { mode: 'combat', actors: [id] };
  }
  if (next?.mode === 'spotlight') {
    const actors = members.filter((id) => next.heroIds.includes(id));
    if (actors.length) return { mode: 'spotlight', actors };
  }
  return { mode: 'party', actors: members };
}

/** How far behind the busiest hero a hero's count may fall before the DM gets a hint. */
export const SPOTLIGHT_GAP = 2;

/** The members who have acted in SPOTLIGHT_GAP fewer rounds than the busiest this session. */
export function quietHeroes(counts: Record<string, number>, members: string[]): string[] {
  const max = Math.max(0, ...members.map((id) => counts[id] ?? 0));
  return members.filter((id) => (counts[id] ?? 0) <= max - SPOTLIGHT_GAP);
}

/** The session's counts after a round in which these heroes' actions reached the DM. */
export function countSpotlight(counts: Record<string, number>, acted: string[]) {
  const next = { ...counts };
  for (const id of new Set(acted)) next[id] = (next[id] ?? 0) + 1;
  return next;
}
