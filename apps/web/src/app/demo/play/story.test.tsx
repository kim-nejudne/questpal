import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Story, wholeSentences, type StoryTurn } from './story';

const opening: StoryTurn = { parts: [{ text: 'The bell rings in the village.' }] };
const streaming: StoryTurn = {
  said: 'Wren: I peek through the gate.',
  parts: [{ text: 'The gate creaks open. A goblin' }],
};
const done: StoryTurn = {
  ...streaming,
  parts: [
    { text: 'The gate creaks open. ' },
    { chips: [{ type: 'gold', amount: 5 }] },
    { text: 'A goblin snorts awake.' },
  ],
};

/** The text of the `aria-live` region, without its alternating no-break space. */
const announced = (turns: StoryTurn[], live: StoryTurn | null) =>
  liveRegion(turns, live).replace(/\u00a0$/, '');
function liveRegion(turns: StoryTurn[], live: StoryTurn | null): string {
  const html = renderToStaticMarkup(
    <Story turns={turns} live={live} waitingText="The DM is writing…" reducedMotion={false} />,
  );
  const m = /<p class="sr-only" aria-live="polite"[^>]*>([\s\S]*?)<\/p>/.exec(html);
  if (!m) throw new Error('no live region');
  return m[1]!;
}

describe('Story', () => {
  it('a retracted reply shows only the redirect, its chips and "The DM rewrote that."; the live region reads the redirect', () => {
    const rewritten: StoryTurn = {
      parts: [{ chips: [{ type: 'gold', amount: 1 }] }, { text: 'The DM tries again.' }],
      rewrote: true,
    };
    const html = renderToStaticMarkup(
      <Story turns={[opening, rewritten]} live={null} waitingText="" reducedMotion={false} />,
    );
    expect(html).toContain('The DM rewrote that.');
    expect(announced([opening, rewritten], null)).toBe('The DM tries again.');
    expect(renderToStaticMarkup(<Story turns={[opening]} live={null} waitingText="" reducedMotion={false} />)).not.toContain('rewrote'); // prettier-ignore
  });

  it('a repeated line (the same redirect twice) still changes the live region, so it is read again', () => {
    const redirect: StoryTurn = { parts: [{ text: 'The ancient rules glow.' }] };
    const once = liveRegion([opening, redirect], null);
    const twice = liveRegion([opening, redirect, redirect], null);
    expect(once).not.toBe(twice);
    expect(announced([opening, redirect, redirect], null)).toBe('The ancient rules glow.');
  });

  it('offers Hear again under the newest finished reply, never under a streaming one', () => {
    const render = (live: StoryTurn | null, onHearAgain?: () => void) =>
      renderToStaticMarkup(<Story turns={[opening, done]} live={live} waitingText="…" reducedMotion={false} onHearAgain={onHearAgain} />); // prettier-ignore
    const hear = (html: string) => (html.match(/Hear again/g) ?? []).length;
    expect(hear(render(null, () => {}))).toBe(1);
    expect(render(null, () => {}).lastIndexOf('Hear again')).toBeGreaterThan(render(null, () => {}).indexOf('A goblin snorts awake.')); // prettier-ignore
    expect(hear(render(streaming, () => {}))).toBe(0);
    expect(hear(render(null))).toBe(0); // no voices or nothing checked yet
  });

  it('announces whole replies only: a streaming reply never reaches the live region', () => {
    expect(announced([opening], streaming)).toBe('The bell rings in the village.');
    expect(announced([opening], { ...streaming, parts: [] })).toBe('The bell rings in the village.'); // prettier-ignore
  });

  it('announces the reply once it is done, whole', () => {
    expect(announced([opening, done], null)).toBe('The gate creaks open. A goblin snorts awake.');
  });

  it('renders the chips inline where they landed, the said bubble and the caret while streaming', () => {
    const html = renderToStaticMarkup(
      <Story turns={[opening]} live={done} waitingText="" reducedMotion={false} />,
    );
    const gate = html.indexOf('creaks');
    const chip = html.indexOf('Gold +5');
    const goblin = html.indexOf('snorts');
    expect(gate).toBeLessThan(chip);
    expect(chip).toBeLessThan(goblin);
    expect(html).toContain('<p class="said">Wren: I peek through the gate.</p>');
    expect(html).toContain('class="caret"');
    expect(html).toContain('story-turn old'); // the opening is muted under the new turn
  });

  it('renders model text as text, never markup', () => {
    const html = renderToStaticMarkup(
      <Story turns={[{ parts: [{ text: '<b>hi</b>' }] }]} live={null} waitingText="" reducedMotion={false} />, // prettier-ignore
    );
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;');
  });
});

describe('wholeSentences (reduced motion)', () => {
  it('keeps finished sentences and holds back the one still streaming', () => {
    expect(wholeSentences('The gate creaks open. A gob')).toBe('The gate creaks open.');
    expect(wholeSentences('“Who goes there?” he squeaks')).toBe('“Who goes there?”');
    expect(wholeSentences('A gob')).toBe('');
  });
});
