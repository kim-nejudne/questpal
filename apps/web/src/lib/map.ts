// The chapter map's layout (DESIGN.md "Chapter map", DECISIONS 86). It reads only the player
// projection, which already drops undiscovered places, so nothing here can name one.
import type { PlayerGame } from '@questpal/shared';

export const MAP_H = 300;
const LEFT = 60;
const ROWS = [240, 150];
/** The fog's width on the right: the same on the TV and a phone, so a phone still shows fog. */
const FOG_W = 150;

export type MapPlace = { id: string; name: string; x: number; y: number; here: boolean };
export type ChapterMapLayout = {
  width: number;
  places: MapPlace[];
  /** Dotted paths between connected places on the map. */
  paths: string[];
  /** The dotted trail from the newest place into the fog. */
  trail: string;
  /** Where the fog begins; the known side is left of it. */
  fogX: number;
};

const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const mx = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
};

/**
 * The current chapter's found places (and the party's place, if it walked ahead), in the order
 * they were found, zigzagging left to right so a new find never moves the old ones; the right
 * 150 units are always fog.
 */
export function chapterMap(game: PlayerGame, width = 560): ChapterMapLayout {
  const order = game.discovered.location;
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  const shown = game.campaign.locations
    .filter((l) => l.chapterId === game.chapterId || l.id === game.locationId)
    .sort((a, b) => rank(a.id) - rank(b.id));
  const fogX = width - FOG_W;
  // shortcut: labels crowd past ~5 places in one chapter; lay out by the graph if chapters grow.
  const step = shown.length > 1 ? Math.min(170, (fogX - 40 - LEFT) / (shown.length - 1)) : 0;
  const places = shown.map((l, i) => ({
    id: l.id,
    name: l.name,
    x: Math.round(LEFT + i * step),
    y: ROWS[i % 2]!,
    here: l.id === game.locationId,
  }));
  const at = new Map(places.map((p) => [p.id, p]));
  const pairs = new Set<string>();
  const paths: string[] = [];
  for (const l of shown)
    for (const to of l.connections) {
      const key = [l.id, to].sort().join(' ');
      if (!at.has(to) || pairs.has(key)) continue;
      pairs.add(key);
      paths.push(curve(at.get(l.id)!, at.get(to)!));
    }
  const last = places.at(-1) ?? { x: LEFT, y: ROWS[0]! };
  return { width, places, paths, trail: curve(last, { x: fogX + 20, y: 140 }), fogX };
}
