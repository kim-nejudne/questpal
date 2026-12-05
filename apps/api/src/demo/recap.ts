// The end card's recap (§4.2 step 6): built from the player projection, so it names only what the
// heroes found and needs no model call or output check (DECISIONS 53). Every name in it is the
// hero's (checked at the start) or the approved campaign's; model text never enters the projection.
import type { PlayerGame } from '@questpal/shared';

/** "A", "A and B", "A, B and C". */
const list = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function demoRecap(g: PlayerGame, heroId: string, companionId: string): string {
  const hero = g.heroes.find((h) => h.id === heroId)!;
  const friend = g.heroes.find((h) => h.id === companionId)!;
  const c = g.campaign;
  const here = c.locations.find((l) => l.id === g.locationId)?.name;
  const places = c.locations; // the projection keeps only found places
  const lines = [
    g.finished
      ? `${hero.name} and ${friend.name} finished ${c.meta.title}!`
      : `${hero.name} and ${friend.name} played ${c.meta.title} until the story paused${here ? ` in ${here}` : ''}.`,
  ];
  // The start place is always "found"; with nothing more, the pause line already names it.
  if (g.finished || places.length > 1)
    lines.push(`They explored ${list(places.map((l) => l.name))}.`);
  if (c.npcs.length) lines.push(`They met ${list(c.npcs.map((n) => n.name))}.`);
  if (c.clues.length) lines.push(`They found ${plural(c.clues.length, 'clue')}.`);
  lines.push(
    `${hero.name} ended with ${hero.gold} gold and ${plural(hero.tokens, 'Hero Token')}` +
      `${hero.level > 1 ? `, at level ${hero.level}` : ''}.`,
  );
  return lines.join(' ');
}
