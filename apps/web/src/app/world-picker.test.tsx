// F82: the landing's world picker. Keys are pure functions; the rendered states come from the
// server markup. Clicking, focus return and data-skin on <html> run in a browser: playtest `landing`.
import { SKIN_IDS } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { artFiles } from './hero';
import { FEATURED, listKey, MORE, radioKey, WorldPicker } from './world-picker';

const noop = () => {};
const html = (skin: (typeof SKIN_IDS)[number], open = false) =>
  renderToStaticMarkup(<WorldPicker skin={skin} onPick={noop} onPeek={noop} initialOpen={open} />);
const attrs = (markup: string, role: string) =>
  [...markup.matchAll(new RegExp(`<[^>]*role="${role}"[^>]*>`, 'g'))].map((m) => m[0]);

describe('world picker keys', () => {
  it('arrows move the checked radio and wrap; Home/End jump', () => {
    expect(radioKey(0, 'ArrowRight', 3)).toBe(1);
    expect(radioKey(2, 'ArrowRight', 3)).toBe(0);
    expect(radioKey(2, 'ArrowDown', 3)).toBe(0);
    expect(radioKey(0, 'ArrowLeft', 3)).toBe(2);
    expect(radioKey(1, 'ArrowUp', 3)).toBe(0);
    expect(radioKey(1, 'Home', 3)).toBe(0);
    expect(radioKey(0, 'End', 3)).toBe(2);
    expect(radioKey(0, 'a', 3)).toBeNull();
    expect(radioKey(0, 'Tab', 3)).toBeNull();
  });

  it('the listbox moves without wrapping, picks on Enter or Space and closes on Esc', () => {
    expect(listKey(0, 'ArrowDown', 7)).toBe(1);
    expect(listKey(6, 'ArrowDown', 7)).toBe(6);
    expect(listKey(0, 'ArrowUp', 7)).toBe(0);
    expect(listKey(3, 'Home', 7)).toBe(0);
    expect(listKey(3, 'End', 7)).toBe(6);
    expect(listKey(3, 'Enter', 7)).toBe('pick');
    expect(listKey(3, ' ', 7)).toBe('pick');
    expect(listKey(3, 'Escape', 7)).toBe('close');
    expect(listKey(3, 'x', 7)).toBeNull();
  });
});

describe('world picker markup', () => {
  it('offers fantasy, pirates and sci-fi as radios and the other 7 skins under More worlds', () => {
    expect(FEATURED).toEqual(['fantasy', 'pirates', 'scifi']);
    expect([...FEATURED, ...MORE].sort()).toEqual([...SKIN_IDS].sort());
    expect(MORE).toHaveLength(7);
  });

  it('checks the active chip, with the only tab stop on it', () => {
    const radios = attrs(html('pirates'), 'radio');
    expect(radios).toHaveLength(3);
    expect(radios.map((r) => r.includes('aria-checked="true"'))).toEqual([false, true, false]);
    expect(radios.map((r) => r.includes('tabindex="0"'))).toEqual([false, true, false]);
  });

  it('with a More worlds skin on, no chip is checked and the first is the tab stop', () => {
    const radios = attrs(html('underwater'), 'radio');
    expect(radios.every((r) => r.includes('aria-checked="false"'))).toBe(true);
    expect(radios.map((r) => r.includes('tabindex="0"'))).toEqual([true, false, false]);
  });

  it('More worlds is a closed listbox button until opened', () => {
    const closed = html('fantasy');
    expect(closed).toContain('aria-haspopup="listbox"');
    expect(closed).toContain('aria-expanded="false"');
    expect(attrs(closed, 'listbox')).toEqual([]);
  });

  it('the open listbox lists the 7 skins with the active one selected', () => {
    const open = html('underwater', true);
    expect(open).toContain('aria-expanded="true"');
    const options = attrs(open, 'option');
    expect(options).toHaveLength(7);
    expect(options.filter((o) => o.includes('aria-selected="true"'))).toEqual([
      expect.stringContaining('id="world-underwater"'),
    ]);
    expect(attrs(open, 'listbox')[0]).toContain('aria-activedescendant="world-underwater"');
  });

  it('every world has an icon file', () => {
    for (const s of SKIN_IDS) expect(html(s)).toMatch(/src="\/icons\/[\w-]+\.svg"/);
    const icons = [...html('fantasy', true).matchAll(/src="(\/icons\/[\w-]+\.svg)"/g)];
    for (const [, src] of icons) expect(existsSync(resolve('apps/web/public', `.${src}`)), src).toBe(true); // prettier-ignore
  });
});

describe('hero art', () => {
  it('loads the three painted layers for art skins and the blurred plate for the rest', () => {
    expect(artFiles('pirates')).toEqual([
      '/landing/pirates/plate.webp',
      '/landing/pirates/creature.webp',
      '/landing/pirates/characters.webp',
    ]);
    expect(artFiles('dinosaurs')).toEqual(['/landing/plate-blur.webp']);
    for (const s of SKIN_IDS)
      for (const f of artFiles(s)) expect(existsSync(resolve('apps/web/public', `.${f}`)), f).toBe(true); // prettier-ignore
  });
});
