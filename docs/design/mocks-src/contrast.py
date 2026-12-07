"""Emit the step 7 contrast tables (markdown) from tokens.css values. WCAG 2.2 relative luminance."""
import re, sys
css = open(sys.argv[1]).read()
def block(sel):
    m = re.search(re.escape(sel) + r'\s*\{(.*?)\n\}', css, re.S); return dict(re.findall(r'--([\w-]+):\s*(#[0-9A-Fa-f]{6})', m.group(1)))
def L(h):
    c = [int(h[i:i+2], 16)/255 for i in (1, 3, 5)]
    c = [x/12.92 if x <= 0.04045 else ((x+0.055)/1.055)**2.4 for x in c]
    return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]
def cr(a, b): la, lb = sorted([L(a), L(b)], reverse=True); return (la+0.05)/(lb+0.05)
def mix(fg, bg, a): return '#' + ''.join(f'{round(int(fg[i:i+2],16)*a + int(bg[i:i+2],16)*(1-a)):02X}' for i in (1, 3, 5))
assert abs(cr('#FFFFFF', '#000000') - 21) < 0.01  # self-check
def _lin(x): return x/12.92 if x <= 0.04045 else ((x+0.055)/1.055)**2.4
def _gam(x): return 12.92*x if x <= 0.0031308 else 1.055*x**(1/2.4) - 0.055
def oklab(h):
    r, g, b = (_lin(int(h[i:i+2], 16)/255) for i in (1, 3, 5))
    l, m, s = (v ** (1/3) for v in (0.4122214708*r + 0.5363325363*g + 0.0514459929*b, 0.2119034982*r + 0.6806995451*g + 0.1073969566*b, 0.0883024619*r + 0.2817188376*g + 0.6299787005*b))
    return (0.2104542553*l + 0.7936177850*m - 0.0040720468*s, 1.9779984951*l - 2.4285922050*m + 0.4505937099*s, 0.0259040371*l + 0.7827717662*m - 0.8086757660*s)
def oklab_mix(a, b, p):
    """CSS color-mix(in oklab, a p, b), as a hex."""
    L, A, B = (x*p + y*(1-p) for x, y in zip(oklab(a), oklab(b)))
    l, m, s = ((L + 0.3963377774*A + 0.2158037573*B)**3, (L - 0.1055613458*A - 0.0638541728*B)**3, (L - 0.0894841775*A - 1.2914855480*B)**3)
    rgb = (4.0767416621*l - 3.3077115913*m + 0.2309699292*s, -1.2684380046*l + 2.6097574011*m - 0.3413193965*s, -0.0041960863*l - 0.7034186147*m + 1.7076147010*s)
    return '#' + ''.join(f'{round(min(1, max(0, _gam(v)))*255):02X}' for v in rgb)
assert oklab_mix('#DDA94A', '#FFFFFF', 1) == '#DDA94A'  # self-check
def skin(t): return {**t, 'color-accent-hover': oklab_mix(t['color-accent'], '#FFFFFF', 0.88)}  # base-layer color-mix
# (label, fg, bg, need, note). fg/bg are token names, or ("mix", fg, bg, alpha) for opacity states.
SKIN = [
  ('Body text on page', 'color-text', 'color-bg', 4.5, ''),
  ('Body text on bg glow (worst case)', 'color-text', 'color-bg-glow', 4.5, 'top of the pattern'),
  ('Body text on panel', 'color-text', 'color-surface', 4.5, 'narration, cards'),
  ('Body text on raised', 'color-text', 'color-surface-raised', 4.5, 'sheet bar, buttons, "said" bubble'),
  ('Body text on input', 'color-text', 'color-surface-sunken', 4.5, 'transcript, text field'),
  ('Muted on page', 'color-text-muted', 'color-bg', 4.5, ''),
  ('Muted on panel', 'color-text-muted', 'color-surface', 4.5, 'older story, labels'),
  ('Muted on raised', 'color-text-muted', 'color-surface-raised', 4.5, 'stat captions, inactive tabs'),
  ('Muted on input', 'color-text-muted', 'color-surface-sunken', 4.5, 'placeholder, counter'),
  ('Primary button label', 'color-on-accent', 'color-accent', 4.5, 'also TV turn banner'),
  ('Primary button hover label', 'color-on-accent', 'color-accent-hover', 4.5, 'landing; accent 88% + white in oklab'),
  ('Gold rule / "DM is writing…" on page', 'color-rule', 'color-bg', 4.5, 'TV status text'),
  ('Gold rule on panel', 'color-rule', 'color-surface', 3, 'ornaments, caret, active-tab underline'),
  ('Ready / ok on panel', 'color-ok', 'color-surface', 4.5, '✅ Ready, ● Live'),
  ('Ready / ok on raised', 'color-ok', 'color-surface-raised', 4.5, ''),
  ('HP bar fill vs track', 'color-hp', 'color-hp-track', 3, 'non-text; number always shown'),
  ('Focus ring vs page', 'color-focus', 'color-bg', 3, 'non-text'),
  ('Focus ring vs panel', 'color-focus', 'color-surface', 3, 'non-text'),
  ('Control border vs input', 'color-border-strong', 'color-surface-sunken', 3, 'non-text, inputs'),
  ('Control border vs panel', 'color-border-strong', 'color-surface', 3, 'non-text, buttons'),
  ('Decorative border vs panel', 'color-border', 'color-surface', None, 'decorative only, never the sole boundary'),
  ('Chip: HP', 'chip-hp-fg', 'chip-hp-bg', 4.5, ''),
  ('Chip: gold', 'chip-gold-fg', 'chip-gold-bg', 4.5, ''),
  ('Chip: dice', 'chip-dice-fg', 'chip-dice-bg', 4.5, ''),
  ('Chip: Hero Token', 'chip-token-fg', 'chip-token-bg', 4.5, ''),
  ('Chip: item', 'chip-item-fg', 'chip-item-bg', 4.5, ''),
  ('Chip: map', 'chip-map-fg', 'chip-map-bg', 4.5, ''),
  ('Chip: rejected', 'chip-reject-fg', 'chip-reject-bg', 4.5, ''),
  ('Die numeral on face', 'die-num', 'die-face', 4.5, 'result is also text'),
  ('Die edge vs panel', 'die-edge', 'color-surface', 3, 'non-text'),
  ('TV dimmed card text (60%)', ('mix', 'color-text', 'color-surface', 0.6), 'color-surface', 4.5, 'combat: not-your-turn cards'),
  ('TV dimmed card muted (60%)', ('mix', 'color-text-muted', 'color-surface', 0.6), 'color-surface', 3, 'archetype at 26 px = large text'),
  ('Disabled button (50%)', ('mix', 'color-text', 'color-surface-raised', 0.5), 'color-surface-raised', None, 'exempt (inactive control, 1.4.3); 🔒 + note carry meaning'),
]
INSP = [
  ('Text on sheet', 'insp-text', 'insp-bg', 4.5, ''), ('Text on card', 'insp-text', 'insp-surface', 4.5, ''),
  ('Muted on sheet', 'insp-muted', 'insp-bg', 4.5, 'labels, 12 px caps'), ('Muted on card', 'insp-muted', 'insp-surface', 4.5, 'args, labels'),
  ('Accent on sheet', 'insp-accent', 'insp-bg', 4.5, '"Try" chip border, links'), ('Accent on card', 'insp-accent', 'insp-surface', 4.5, '{ } copy'),
  ('OK on card', 'insp-ok', 'insp-surface', 4.5, '✓ tool passed, cached'), ('Reject on card', 'insp-reject', 'insp-surface', 4.5, '✋ rejected'),
  ('Card border vs sheet', 'insp-border', 'insp-bg', None, 'decorative; cards also differ in fill'),
]
def rows(pairs, t):
    out = ['| Pair | Foreground | Background | Ratio | Needs | Result | Note |', '|---|---|---|---:|---:|---|---|']
    fails = 0
    for lab, f, b, need, note in pairs:
        if isinstance(f, tuple): fg = mix(t[f[1]], t[f[2]], f[3]); fn = f'`{f[1]}` @ {int(f[3]*100)}% = {fg}'
        else: fg = t[f]; fn = f'`--{f}` {fg}'
        bg = t[b]; r = cr(fg, bg)
        res = ('exempt' if 'exempt' in note else 'decorative') if need is None else ('✅ pass' if r >= need else '❌ FAIL')
        fails += need is not None and r < need
        out.append(f"| {lab} | {fn} | `--{b}` {bg} | {r:.2f} | {need or '—'} | {res} | {note} |")
    return out, fails
total = 0
for name in re.findall(r'\[data-skin="([\w-]+)"\]', css):  # every skin in the file
    o, f = rows(SKIN, skin(block(f'[data-skin="{name}"]'))); total += f; print(f'\n### {name}\n'); print('\n'.join(o))
insp = {}
for m in re.finditer(r':root\s*\{(.*?)\n\}', css, re.S): insp.update(re.findall(r'--([\w-]+):\s*(#[0-9A-Fa-f]{6})', m.group(1)))
o, f = rows(INSP, dict(insp)); total += f; print('\n### Inspector (🔧 panel, every skin)\n'); print('\n'.join(o))
print(f'\n<!-- failures: {total} -->')
