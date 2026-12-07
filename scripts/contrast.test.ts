// F51: every skin in the app's tokens.css passes the WCAG AA pairs of docs/design/mocks-src/contrast.py.
import { readFileSync } from 'node:fs';
import { SKIN_IDS } from '../packages/shared/src/themes.ts';
import { describe, expect, it } from 'vitest';
import {
  checkInspector,
  checkSkin,
  contrastRatio,
  mix,
  oklabMix,
  pairKeys,
  skinBlocks,
  TOKENS_PATH,
} from './contrast.ts';

const css = readFileSync(TOKENS_PATH, 'utf8');
const skins = skinBlocks(css);

describe('contrast', () => {
  it('computes WCAG ratios', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 2);
    expect(contrastRatio('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
    expect(mix('#FFFFFF', '#000000', 0.5)).toBe('#808080');
    expect(oklabMix('#DDA94A', '#FFFFFF', 1)).toBe('#DDA94A');
    expect(oklabMix('#DDA94A', '#FFFFFF', 0)).toBe('#FFFFFF');
    expect(oklabMix('#DDA94A', '#FFFFFF', 0.88)).toBe('#E1B464'); // contrast.py
  });

  it('builds every skin the themes map to', () => {
    expect(Object.keys(skins).sort()).toEqual([...SKIN_IDS].sort());
  });

  it('gives every skin the same token names', () => {
    const names = (s: string) => Object.keys(skins[s]!.tokens).sort();
    for (const s of SKIN_IDS) expect(names(s), s).toEqual(names('fantasy'));
  });

  it.each(SKIN_IDS)('%s passes every pair', (s) => {
    const failing = checkSkin(skins[s]!.colors).filter((r) => r.pass === false);
    expect(failing.map((r) => `${r.label} ${r.ratio.toFixed(2)}`)).toEqual([]);
  });

  it('passes the inspector pairs', () => {
    expect(checkInspector(css).filter((r) => r.pass === false)).toEqual([]);
  });

  it('checks the same pairs as contrast.py', () => {
    const py = readFileSync('docs/design/mocks-src/contrast.py', 'utf8');
    // Each Python tuple: ('label', 'fg' or ("mix", 'fg', 'bg', a), 'bg', need, 'note').
    const tuples = [
      ...py.matchAll(
        /\('([^']+)', (\('mix', '[\w-]+', '[\w-]+', [\d.]+\)|'[\w-]+'), '([\w-]+)', ([\d.]+|None),/g,
      ),
    ];
    const keys = tuples.map(([, l, f, b, n]) => `${l} ${f!.replace(/[()' ]/g, '')} ${b} ${n}`);
    expect(keys).toEqual(pairKeys());
  });

  it.each(SKIN_IDS)('%s checks the landing hover label', (s) => {
    const row = checkSkin(skins[s]!.colors).find((r) => r.label === 'Primary button hover label');
    expect(row?.pass).toBe(true);
  });

  it('fails a pair below its need', () => {
    const bad = { ...skins.fantasy!.colors, 'color-text-muted': '#5A4430' };
    expect(
      checkSkin(bad)
        .filter((r) => r.pass === false)
        .map((r) => r.label),
    ).toContain('Muted on page');
  });
});
