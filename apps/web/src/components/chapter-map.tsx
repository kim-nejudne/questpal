// Chapter map (DESIGN.md "Chapter map", mock `table`): the found places of this chapter on a dotted
// path, the party's place in the accent color, and fog with "?" marks where nobody has been yet.
import type { PlayerGame } from '@questpal/shared';
import { useId } from 'react';
import { chapterMap, MAP_H } from '../lib/map';

type ChapterMapProps = {
  game: PlayerGame;
  /** viewBox width: 560 on the TV, 320 on a phone so the 20-unit names render at about 20 px. */
  width?: number;
};

export function ChapterMap({ game, width }: ChapterMapProps) {
  const fogId = useId(); // one filter per map, so a second map on a page keeps its own fog
  const m = chapterMap(game, width);
  const here = m.places.find((p) => p.here);
  // Fog centers stay inside the box (less the blur), so its soft edge isn't cut off.
  const fog = (f: number) => Math.round(m.fogX + (m.width - 55 - m.fogX) * f);
  const label = `Chapter map. ${here ? `You are at ${here.name}. ` : ''}Places found: ${m.places.map((p) => p.name).join(', ')}.`; // prettier-ignore
  return (
    <svg className="chapter-map" viewBox={`0 0 ${m.width} ${MAP_H}`} role="img" aria-label={label}>
      <defs>
        <filter id={fogId} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="14" />
        </filter>
      </defs>
      <path className="map-path" d={m.trail} />
      {m.paths.map((d) => (
        <path key={d} className="map-path" d={d} />
      ))}
      <g className="map-fog" filter={`url(#${fogId})`}>
        <ellipse cx={fog(0.25)} cy="95" rx="55" ry="50" />
        <ellipse cx={fog(0.8)} cy="70" rx="50" ry="50" />
        <ellipse cx={fog(0.55)} cy="185" rx="65" ry="45" />
      </g>
      <text className="map-unknown" x={fog(0.25)} y="105">
        ?
      </text>
      <text className="map-unknown" x={fog(0.8)} y="80">
        ?
      </text>
      <text className="map-unknown" x={fog(0.55)} y="195">
        ?
      </text>
      {m.places.map((p) => (
        <g key={p.id}>
          {p.here ? (
            <>
              <circle className="map-here" cx={p.x} cy={p.y} r="20" />
              <image
                href="/icons/footprints.svg"
                x={p.x - 13}
                y={p.y - 13}
                width="26"
                height="26"
              />
            </>
          ) : (
            <circle className="map-visited" cx={p.x} cy={p.y} r="14" />
          )}
          {/* Upper-row names sit above the marker, lower-row names below, clear of the paths. */}
          <text className="map-name" x={p.x - 16} y={p.y < 200 ? p.y - 32 : p.y + 46}>
            {p.name}
          </text>
        </g>
      ))}
    </svg>
  );
}
