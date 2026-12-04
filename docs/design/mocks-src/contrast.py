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
for name, sel in (('Fantasy (Candle & Ink)', '[data-skin="fantasy"]'), ('Pirates', '[data-skin="pirates"]')):
    o, f = rows(SKIN, block(sel)); total += f; print(f'\n### {name}\n'); print('\n'.join(o))
insp = {}
for m in re.finditer(r':root\s*\{(.*?)\n\}', css, re.S): insp.update(re.findall(r'--([\w-]+):\s*(#[0-9A-Fa-f]{6})', m.group(1)))
o, f = rows(INSP, dict(insp)); total += f; print('\n### Inspector (🔧 panel, every skin)\n'); print('\n'.join(o))
print(f'\n<!-- failures: {total} -->')
