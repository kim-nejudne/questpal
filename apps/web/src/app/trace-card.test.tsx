// F83: the landing's trace card renders the replay file's 🔧 trace read-only with the panel's cards,
// and the row the clip's chip came from follows the clip's frame. The clip and disclosure in a browser:
// playtest `landing`.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { clipLink, clipOf, firstStep, parseReplay } from '../lib/replay';
import { SeeItPlay } from './clip';
import { TraceCard } from './trace-card';
import { usd } from './demo/play/under-the-hood';

const file = parseReplay(
  JSON.parse(readFileSync(resolve(import.meta.dirname, '../../public/replays/demo.json'), 'utf8')),
);
const trace = file.trace!;
const names = file.names ?? {};
const clip = clipOf(file);
const card = (shown: number) =>
  renderToStaticMarkup(<TraceCard trace={trace} names={names} link={clipLink(clip, shown)} />);
const linkedRows = (html: string) =>
  [...html.matchAll(/<div [^>]*class="uth-tool"[^>]*>/g)]
    .filter(([tag]) => tag.includes('data-linked="true"'))
    .map(([tag]) => tag.match(/data-tool="([^"]+)"/)![1]);

describe('landing trace card', () => {
  it("shows the file's turns, session cost and every tool call by name", () => {
    const html = card(firstStep(clip));
    expect(html).toContain(`<dd>${trace.turns.length}</dd>`);
    expect(html).toContain(usd(trace.costUsd));
    expect(html).toContain(`${trace.strikes}/${trace.strikesToEnd}`);
    trace.turns.forEach((t, i) => {
      expect(html).toContain(`data-turn="${t.turnId}"`);
      expect(html).toContain(`T${i + 1} · `);
      for (const call of t.tools) expect(html).toContain(`data-tool="${call.name}"`);
    });
    expect(html).toContain('href="/demo"');
  });

  it('opens the first turn and leaves the rest collapsed', () => {
    const html = card(firstStep(clip));
    const opens = [
      ...html.matchAll(/<details class="card uth-turn" data-turn="([^"]+)"( open="")?/g),
    ];
    expect(opens.map((m) => !!m[2])).toEqual(trace.turns.map((_, i) => i === 0));
  });

  it("tints the clip's chip's tool row only while the clip shows that chip", () => {
    const gold = clip.frames.findIndex((f) => 'chip' in f && f.chip.tool === 'change_gold');
    expect(linkedRows(card(firstStep(clip)))).toEqual([]);
    expect(linkedRows(card(gold))).toEqual([]); // the roll before it is a visitor's roll: no tool
    expect(linkedRows(card(gold + 1))).toEqual(['change_gold']);
    expect(linkedRows(card(clip.frames.length))).toEqual(['change_gold']);
  });

  it('the server renders the clip paused on its first frame, with the caption and a pressed toggle', () => {
    const html = renderToStaticMarkup(
      <SeeItPlay replay={clip} title="Dragonfall Keep" trace={trace} names={names} />,
    );
    expect(html.match(/data-shown="true"/g)).toHaveLength(firstStep(clip));
    expect(html).not.toContain('data-linked="true"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/real/i);
  });
});
