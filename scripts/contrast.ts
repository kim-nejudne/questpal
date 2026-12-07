// `pnpm contrast [tokens.css]`: docs/design/mocks-src/contrast.py's WCAG AA check (WCAG 2.2 relative
// luminance, the same pairs and needs) over every `[data-skin]` block and the inspector. Prints the
// markdown tables and exits 1 on any failure. `scripts/contrast.test.ts` runs it in `pnpm test`.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TOKENS_PATH = 'apps/web/src/styles/tokens.css';

type Fg = string | readonly ['mix', string, string, number];
type Pair = readonly [label: string, fg: Fg, bg: string, need: number | null, note: string];
export type Row = { label: string; fg: string; bg: string; ratio: number; need: number | null; pass: boolean | null; note: string }; // prettier-ignore

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export const contrastRatio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** `fg` at opacity `a` over `bg`, as contrast.py's `mix` (round half to even, as Python's round). */
export const mix = (fg: string, bg: string, a: number) =>
  '#' +
  [1, 3, 5]
    .map((i) => {
      const v = parseInt(fg.slice(i, i + 2), 16) * a + parseInt(bg.slice(i, i + 2), 16) * (1 - a);
      const r = Math.abs(v - Math.trunc(v) - 0.5) < 1e-9 ? 2 * Math.round(v / 2) : Math.round(v);
      return r.toString(16).toUpperCase().padStart(2, '0');
    })
    .join('');

// The pairs of contrast.py, unchanged. Keep the two lists in step.
const SKIN: Pair[] = [
  ['Body text on page', 'color-text', 'color-bg', 4.5, ''],
  ['Body text on bg glow (worst case)', 'color-text', 'color-bg-glow', 4.5, 'top of the pattern'],
  ['Body text on panel', 'color-text', 'color-surface', 4.5, 'narration, cards'],
  ['Body text on raised', 'color-text', 'color-surface-raised', 4.5, 'sheet bar, buttons, "said" bubble'],
  ['Body text on input', 'color-text', 'color-surface-sunken', 4.5, 'transcript, text field'],
  ['Muted on page', 'color-text-muted', 'color-bg', 4.5, ''],
  ['Muted on panel', 'color-text-muted', 'color-surface', 4.5, 'older story, labels'],
  ['Muted on raised', 'color-text-muted', 'color-surface-raised', 4.5, 'stat captions, inactive tabs'],
  ['Muted on input', 'color-text-muted', 'color-surface-sunken', 4.5, 'placeholder, counter'],
  ['Primary button label', 'color-on-accent', 'color-accent', 4.5, 'also TV turn banner'],
  ['Primary button hover label', 'color-on-accent', 'color-accent-hover', 4.5, 'landing; accent 88% + white in oklab'],
  ['Gold rule / "DM is writing…" on page', 'color-rule', 'color-bg', 4.5, 'TV status text'],
  ['Gold rule on panel', 'color-rule', 'color-surface', 3, 'ornaments, caret, active-tab underline'],
  ['Ready / ok on panel', 'color-ok', 'color-surface', 4.5, '✅ Ready, ● Live'],
  ['Ready / ok on raised', 'color-ok', 'color-surface-raised', 4.5, ''],
  ['HP bar fill vs track', 'color-hp', 'color-hp-track', 3, 'non-text; number always shown'],
  ['Focus ring vs page', 'color-focus', 'color-bg', 3, 'non-text'],
  ['Focus ring vs panel', 'color-focus', 'color-surface', 3, 'non-text'],
  ['Control border vs input', 'color-border-strong', 'color-surface-sunken', 3, 'non-text, inputs'],
  ['Control border vs panel', 'color-border-strong', 'color-surface', 3, 'non-text, buttons'],
  ['Decorative border vs panel', 'color-border', 'color-surface', null, 'decorative only, never the sole boundary'],
  ['Chip: HP', 'chip-hp-fg', 'chip-hp-bg', 4.5, ''],
  ['Chip: gold', 'chip-gold-fg', 'chip-gold-bg', 4.5, ''],
  ['Chip: dice', 'chip-dice-fg', 'chip-dice-bg', 4.5, ''],
  ['Chip: Hero Token', 'chip-token-fg', 'chip-token-bg', 4.5, ''],
  ['Chip: item', 'chip-item-fg', 'chip-item-bg', 4.5, ''],
  ['Chip: map', 'chip-map-fg', 'chip-map-bg', 4.5, ''],
  ['Chip: rejected', 'chip-reject-fg', 'chip-reject-bg', 4.5, ''],
  ['Die numeral on face', 'die-num', 'die-face', 4.5, 'result is also text'],
  ['Die edge vs panel', 'die-edge', 'color-surface', 3, 'non-text'],
  ['TV dimmed card text (60%)', ['mix', 'color-text', 'color-surface', 0.6], 'color-surface', 4.5, 'combat: not-your-turn cards'],
  ['TV dimmed card muted (60%)', ['mix', 'color-text-muted', 'color-surface', 0.6], 'color-surface', 3, 'archetype at 26 px = large text'],
  ['Disabled button (50%)', ['mix', 'color-text', 'color-surface-raised', 0.5], 'color-surface-raised', null, 'exempt (inactive control, 1.4.3); 🔒 + note carry meaning'],
]; // prettier-ignore
const INSP: Pair[] = [
  ['Text on sheet', 'insp-text', 'insp-bg', 4.5, ''],
  ['Text on card', 'insp-text', 'insp-surface', 4.5, ''],
  ['Muted on sheet', 'insp-muted', 'insp-bg', 4.5, 'labels, 12 px caps'],
  ['Muted on card', 'insp-muted', 'insp-surface', 4.5, 'args, labels'],
  ['Accent on sheet', 'insp-accent', 'insp-bg', 4.5, '"Try" chip border, links'],
  ['Accent on card', 'insp-accent', 'insp-surface', 4.5, '{ } copy'],
  ['OK on card', 'insp-ok', 'insp-surface', 4.5, '✓ tool passed, cached'],
  ['Reject on card', 'insp-reject', 'insp-surface', 4.5, '✋ rejected'],
  ['Card border vs sheet', 'insp-border', 'insp-bg', null, 'decorative; cards also differ in fill'],
]; // prettier-ignore

const HEX = /--([\w-]+):\s*(#[0-9A-Fa-f]{6})/g;
const NAME = /--([\w-]+):/g;

/** Every `[data-skin="…"] { … }` block: all the token names it sets, and its hex colors. */
export function skinBlocks(css: string) {
  const out: Record<string, { tokens: Record<string, true>; colors: Record<string, string> }> = {};
  for (const [, id, body] of css.matchAll(/\[data-skin="([\w-]+)"\]\s*\{(.*?)\n\}/gs)) {
    out[id!] = {
      tokens: Object.fromEntries([...body!.matchAll(NAME)].map((m) => [m[1]!, true])),
      colors: Object.fromEntries([...body!.matchAll(HEX)].map((m) => [m[1]!, m[2]!])),
    };
  }
  return out;
}

function rows(pairs: Pair[], t: Record<string, string>): Row[] {
  return pairs.map(([label, f, b, need, note]) => {
    const fg = typeof f === 'string' ? t[f] : mix(t[f[1]]!, t[f[2]]!, f[3]);
    const bg = t[b];
    if (!fg || !bg) throw new Error(`${label}: --${typeof f === 'string' ? f : f[1]} or --${b} is missing`); // prettier-ignore
    const ratio = contrastRatio(fg, bg);
    return { label, fg, bg, ratio, need, pass: need === null ? null : ratio >= need, note };
  });
}

const lin = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const gam = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const oklab = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number]; // prettier-ignore
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt) as [number, number, number];
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
/** CSS `color-mix(in oklab, a p, b)` as a hex, as contrast.py's `oklab_mix`. */
export function oklabMix(a: string, b: string, p: number): string {
  const ob = oklab(b);
  const [L, A, B] = oklab(a).map((v, i) => v * p + ob[i]! * (1 - p)) as [number, number, number];
  const [l, m, s] = [
    L + 0.3963377774 * A + 0.2158037573 * B,
    L - 0.1055613458 * A - 0.0638541728 * B,
    L - 0.0894841775 * A - 1.291485548 * B,
  ].map((v) => v ** 3) as [number, number, number];
  return (
    '#' +
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
      .map((v) =>
        Math.round(Math.min(1, Math.max(0, gam(v))) * 255)
          .toString(16)
          .toUpperCase()
          .padStart(2, '0'),
      )
      .join('')
  );
}

// tokens.css's base layer derives the landing's hover from each skin's accent.
export const checkSkin = (colors: Record<string, string>) =>
  rows(SKIN, { ...colors, 'color-accent-hover': oklabMix(colors['color-accent']!, '#FFFFFF', 0.88) }); // prettier-ignore
/** Each pair as `label fg bg need`, to compare with contrast.py's lists. */
export const pairKeys = () =>
  [...SKIN, ...INSP].map(
    ([l, f, b, n]) => `${l} ${typeof f === 'string' ? f : f.join(',')} ${b} ${n ?? 'None'}`,
  );
export function checkInspector(css: string) {
  const t: Record<string, string> = {};
  for (const [, body] of css.matchAll(/:root\s*\{(.*?)\n\}/gs))
    for (const m of body!.matchAll(HEX)) t[m[1]!] = m[2]!;
  return rows(INSP, t);
}

function table(title: string, rs: Row[]): string {
  const lines = rs.map((r) => {
    const res = r.pass === null ? (r.note.includes('exempt') ? 'exempt' : 'decorative') : r.pass ? '✅ pass' : '❌ FAIL'; // prettier-ignore
    return `| ${r.label} | ${r.fg} | ${r.bg} | ${r.ratio.toFixed(2)} | ${r.need ?? '—'} | ${res} | ${r.note} |`;
  });
  return [`\n### ${title}\n`, '| Pair | Foreground | Background | Ratio | Needs | Result | Note |', '|---|---|---|---:|---:|---|---|', ...lines].join('\n'); // prettier-ignore
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const css = readFileSync(process.argv[2] ?? TOKENS_PATH, 'utf8');
  let failures = 0;
  for (const [id, { colors }] of Object.entries(skinBlocks(css))) {
    const rs = checkSkin(colors);
    failures += rs.filter((r) => r.pass === false).length;
    console.log(table(id, rs));
  }
  const insp = checkInspector(css);
  failures += insp.filter((r) => r.pass === false).length;
  console.log(table('Inspector (every skin)', insp));
  console.log(`\n<!-- failures: ${failures} -->`);
  process.exitCode = failures ? 1 : 0;
}
