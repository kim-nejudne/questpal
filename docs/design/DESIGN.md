# QuestPal design reference

Build sessions follow this from F01. The mocks in this folder are the visual target; `docs/spec.md` and this file win where they disagree with a mock. Anything not covered here follows the nearest existing component, and a gap is recorded in `docs/DECISIONS.md`.

Source (design pass 2026-12-05, Kim; Figma explorations at https://www.figma.com/design/J2uC2Abq3pDXbreMS7UtHj):

- `mocks-src/tokens.css`: **the source of truth for every token value.** `tokens.md` mirrors it with the contrast tables; `DECISIONS.md` (V1–V10, I-1–I-7) holds the interaction details this file summarizes.
- `mocks-src/mock.css`: component styles the mocks use (all values from tokens).
- `mocks-src/landing.html` → `mocks/landing-phone.png`: the v1 landing, **superseded** by Landing v2 below.
- **Landing v2** (Kim approved 2026-12-07): Figma page "Landing v2" (https://www.figma.com/design/J2uC2Abq3pDXbreMS7UtHj/?node-id=33-14) → `mocks/landing-v2-*.jpg`: `desktop-1440` (full page, fantasy), `hero-pirates-1440`, `hero-scifi-1440`, `hero-1280x800`, `tablet-820` (hero + diagram), `phone-390` (full page), `hero-360x640`, `hero-text-150` (1440 at `--text-scale` 1.5), `states` (fallbacks, picker, hover/focus, paused clip). Art: `apps/web/public/landing/`.
- `mocks-src/demo-play.html` (`?skin=fantasy|pirates&state=default|streaming|roll|panel`) → `mocks/demo-play-phone*.png`
- `mocks-src/table.html` (`?state=explore|combat`) → `mocks/table-tv.png`, `mocks/table-tv-combat.png`
- `mocks-src/seat.html` (`?state=explore|locked`, width ≥700 px = tablet) → `mocks/seat-phone.png`, `mocks/seat-phone-locked.png`, `mocks/seat-tablet.png`
- `mocks-src/contrast.py`: the WCAG AA check every skin must pass with 0 failures. `pnpm contrast` (`scripts/contrast.ts`) runs the same pairs over the app's `tokens.css` in CI.
- `mocks-src/render.sh`: re-renders the PNGs with headless Chromium.

## Tokens

The app copies `mocks-src/tokens.css` into `apps/web` as its token layer (same names) and exposes it to Tailwind v4 through `@theme inline` (`tokens.md`, "Tailwind mapping"). Values stay in CSS variables; a skin switch is one `data-skin` attribute on `<html>`, never a rebuild.

Three layers:

1. **Base** (`:root`): type, space, sizes, radius, elevation, motion. Same in every skin.
2. **Skin** (`[data-skin="fantasy"|"pirates"|…]`): palette, display font, `--font-display-weight`, `--font-display-scale`, `--pattern-bg`, `--ornament`, chip colors, dice skin. Every skin sets every name.
3. **Inspector** (`--insp-*`): the 🔧 panel and the landing's trace, under-the-hood and live-numbers blocks. Same in every skin.

Key values (full list in `tokens.css` and `tokens.md`):

| Token | Fantasy | Pirates | Sci-fi | Use |
| --- | --- | --- | --- | --- |
| `--color-bg` | `#16100B` | `#0B171C` | `#0E0C1A` | page |
| `--color-surface` | `#241A12` | `#14262D` | `#1A1730` | narration panel, cards |
| `--color-surface-raised` | `#30241A` | `#1C333B` | `#252140` | sheet bar, secondary buttons, "said" bubble |
| `--color-surface-sunken` | `#100B07` | `#08121A` | `#090814` | inputs, transcript |
| `--color-border` | `#5A4430` | `#2F5560` | `#3E3866` | **decorative only** |
| `--color-border-strong` | `#8C6E4E` | `#5E8D97` | `#7A72AE` | every control boundary (≥3:1) |
| `--color-text` | `#F2E3C4` | `#F3E8D0` | `#F3EDE4` | body text |
| `--color-text-muted` | `#C2AE8A` | `#B5C7C2` | `#BDB6D6` | older story, captions |
| `--color-accent` / `--color-rule` | `#DDA94A` | `#D8A443` | `#F2A65A` | primary button, TV banner / ornaments, caret, active tab |
| `--color-on-accent` | `#16100B` | `#0B171C` | `#0E0C1A` | text on accent |
| `--color-focus` | `#F5D27A` | `#F2CF7A` | `#FFD08A` | 3 px focus ring, 2 px offset |
| `--color-ok` | `#8FD694` | `#8FD694` | `#8FD694` | ✅ Ready, ● Live |
| `--color-hp` / `--color-hp-track` | `#E0605A` / `#3B2C1F` | `#E8695E` / `#22404A` | `#F0706A` / `#2E2850` | HP bar |
| `--chip-{hp,gold,dice,token,item,map,reject}-{bg,fg}` | see `tokens.css` | | | event chips |
| `--die-face` / `--die-edge` / `--die-num` | `#7A4E2A` / `#DDA94A` / `#FFF1DC` | `#5B3A22` / `#D8A443` / `#F3E8D0` | `#2C2F5E` / `#F2A65A` / `#F3EDE4` | dice skin |

The seven theme skins (post-apocalyptic, cyberpunk, dinosaurs, superheroes, underwater, space station, haunted house; F74) set the same names; their values are in `tokens.css` and summed up in `tokens.md` "Theme skins".

There is no `danger` token: the app has no destructive red button in play screens. Parent and admin screens use `--chip-hp-bg` with `--chip-hp-fg` for destructive actions (delete kid, delete campaign), always with a text label and a confirm step.

Inspector: `--insp-bg #1B1F27`, `--insp-surface #252A34`, `--insp-border #3A4150`, `--insp-text #E6E9EF`, `--insp-muted #A3ABBA`, `--insp-accent #7AB8FF`, `--insp-ok #6FD08C`, `--insp-reject #FFB86B`, `--insp-font-size 15px` (dense key/value rows 14 px).

Spacing: 4 px grid, `--space-1…12` = 4, 8, 12, 16, 20, 24, 32, 40, 48. Sizes: `--tap-min 48`, `--tap-lg 56`, `--tap-xl 64`, `--mic-size 140` (72 when combat-locked), `--die-size 56`, `--die-size-tv 200`. Radius: chip 999, control 12, card 14, sheet 20. Shadows: `--shadow-raise`, `--shadow-sheet`. **Dark only**, one scheme per skin (V2).

Components use only these tokens: no literal colors, sizes, durations or shadows outside them.

## Type

| Role | Face | Weight | Size / line height |
| --- | --- | --- | --- |
| Display (headings only) | skin: Fraunces (fantasy), Pirata One (pirates), Oxanium (sci-fi); the seven theme skins in `tokens.md` "Theme skins" | `--font-display-weight` (600 / 400 / 600) | `--text-xl` × `--font-display-scale` for screen titles; landing h1 40 px × scale on phones, `--text-display-hero` 72 px × scale from 1024 px; TV title `--text-tv-heading` (44) × scale; `--leading-tight` 1.15 |
| Body, buttons, chips | Atkinson Hyperlegible Next | 400, 700 | device base `--text-base` 18 / 1.45; story 1.55; secondary `--text-sm` 16; meta only `--text-xs` 14 (never story text) |
| TV | Atkinson Hyperlegible Next | 400, 700 | narration `--text-tv-narration` 36 / 1.55; labels and party strip `--text-tv-body` 26 |
| Inspector, code | JetBrains Mono | 400, 700 | 15 px panel, 14 px key/value rows, 12 px uppercase labels |

Every `--text-*` token is `calc(px × --text-scale)`. `--text-scale` is the per-device text-size setting (1, 1.25, 1.5).

Font loading (the theme skins add Bungee, Audiowide, Chewy, Bangers, Fredoka 600, Exo 2 600 and Mystery Quest, one weight each, F74): `next/font/google` (self-hosted at build time, no request to Google from the browser), Latin subset, `display: swap`, only the weights above. The display font of a skin loads only when that skin is active. No other faces or weights.

Icons: the state and chip emoji (❤️ 🪙 ⭐ 🎲 🎒 🗺️ ✋ and the UI set: 🔊 🔇 🔁 🔧 📖 🎤 📜 🧙 ⚔️ 🔦 👀 💤 ✍️ ✅ 🔒 🧪 🛡️) render from one bundled SVG emoji set (Noto Emoji, Apache-2.0, credited on `/privacy` and in the README) through one `<Icon name>` component, never from the OS emoji font. Each skin adds a small SVG set: 4 archetype portraits, map markers, ornament. The mocks' emoji stand-ins (🏹 🛡️ 🔮 🔭) are placeholders for those; sci-fi has its own portraits (`public/icons/scifi-*.svg`, F51); space station shares them; the other six theme skins (F74) use the stand-ins until theirs are drawn.

## Components

States everywhere: focus = 3 px `--color-focus` outline, 2 px offset; disabled = 50% opacity plus a text cue (🔒 or a note), never opacity alone; pressed = 2 px down, shadow removed (no motion with reduced motion).

- **Button** (`.btn`): min height 48, `--radius-control`, 2 px `--color-border-strong`, `--color-surface-raised`, body 18 px, icon + label left-aligned. Variants: **primary** (`--color-accent` fill, `--color-on-accent` bold text, 56 high, 3 px bottom shadow), **xl** (64 high, 20 px: Play the demo, Roll, I'm ready, Send on your turn), **icon** (48×48, header buttons; carries `aria-label`, toggles carry `aria-pressed`), **sm** (48 high, 16 px), **try** (dashed 2 px `--insp-accent`, `--insp-bg`, mono 16 px: "🔧 Try: ask the DM for 1000 gold"). Loading: label stays, a small spinner replaces the icon, `aria-busy`. Mocks: all.
- **Suggestion button**: a full-width `.btn` per DM choice (≤3), icon + text ≤40 characters. Replaced by the roll card while a roll is requested. Mock: `demo-play` default.
- **Text input** (`.field`): 52 high, `--color-surface-sunken`, 2 px `--color-border-strong`, placeholder "Or type what you do…" in muted, `0/280` counter at 14 px (turns `--chip-hp-bg` text at 280). Send = 52×52 icon button ➤. While the DM is writing: placeholder "The DM is telling the story…", Send disabled. Mock: `demo-play` default, streaming.
- **Narration panel** (`.panel.story`): `--color-surface`, 1 px decorative border, radius 14, padding 16; content bottom-aligned, top 56 px fades out (mask); older paragraphs muted; the player's own line in a right-aligned "said" bubble; ornament (`--ornament`, gold) between rounds; inline event chips; 🔁 Hear again (sm button) under the newest reply. Streaming: words fade in per batch (`--dur-word`), gold quill caret at the end. Auto-follows unless scrolled up, then a "↓ New story" pill. `aria-live="polite"` announces whole replies only. Mocks: `demo-play` default, streaming; `table` (TV sizes).
- **Event chip** (wax seal): pill, radius 999, bold 16 px, 4/12 px padding, a 26 px round seal holding the icon, inset highlight + 2 px drop shadow. Types and colors: ❤️ HP (hp), 🪙 gold, 🎲 dice, ⭐ Hero Token (token), 🎒 item and moves (item), 🗺️ discovery (map), ✋ rejected (reject). Text is always icon + word + number; the hero's name is added when it isn't the viewer's hero ("❤️ Bramble HP −2"). Press-in 180 ms with `--ease-press`. Plain label; tappable (jumps to its tool call) only while the 🔧 panel is open. TV: 26 px text, 40 px seal. Mocks: `demo-play`, `table`.
- **Sheet bar**: `--color-surface-raised`, radius 12, min height 56, `--shadow-raise`; portrait (36 px), hero name bold, ❤️ HP x/y with an 86 px HP bar, 🪙 gold, ⭐ tokens, ▾ (tap opens the full sheet). A value changed by a chip glows in the chip's color for `--dur-glow` (2 s). Mock: `demo-play` default.
- **HP bar**: 8 px (12 on TV) track `--color-hp-track`, fill `--color-hp`, radius 4. The number is always shown next to it.
- **Roll card**: panel with 2 px `--color-rule` border: "🎲 The DM asks for a roll!", the reason in muted 16 px, a 56 px die showing "?", and an xl primary button "🎲 Roll d20 + Quick (+3)". The target is never shown before the roll. Tumble ≥700 ms, "Rolling…" text after 3 s; result line "14 + 3 Quick = 17 · Need 10 · Success!", then it becomes a 🎲 chip. Natural 20: gold-leaf burst + "Amazing!"; natural 1: wobble + "Oops, something silly!". Advantage: two dice, lower grayed. Failed roll with ⭐ left: "⭐ Use a Hero Token to reroll?". Mock: `demo-play` roll.
- **Die** (SVG d20): face `--die-face`, edge `--die-edge` 2.5 px, numerals `--die-num` bold. 56 px inline, 120 px in the TV "Last roll" card, 200 px TV center die for 2 s.
- **Header** (demo): one line, display-font title (ellipsis), then three 48 px icon buttons: 📖 reading level (icon over "9–10"), 🔊/🔇 read-aloud (`aria-pressed`; moving sound waves while speaking; "👆 Tap to hear the DM" hint when autoplay is blocked; hidden when no voices), 🔧 panel. Fits "Dragonfall Keep" at 360 px. Mock: `demo-play`.
- **🔧 Under-the-hood panel** (inspector register): phone = bottom sheet over a 55% black scrim, two heights (40% peek, 90% full), handle, radius 20 top, `--shadow-sheet`; desktop (≥1024 px) = 420 px side panel. Sticky session totals card (3-column grid: turns, cost, avg time, tokens in, cached, out, rejected, strikes x/3, prompt). One collapsible card per turn, newest first and expanded: header `T4 · sonnet-5.5 · 1.2 s · $0.004 · 2 tools · 1 ✋`; key/value rows (62 px label column): tokens with a cached-share bar, time (first token, total), tools (name, args as collapsed JSON with copy, result, ✓ ok / ✋ reject + reason), guard verdicts, memory, prompt (name, version, short hash, copy). Mock: `demo-play` panel.
- **Portrait**: round, `--color-surface-sunken`, 2 px inset `--color-rule` ring; 36 (sheet bar), 44, 52 (seat), 80 (TV hero card), 64 (TV monster).
- **TV hero card**: `--color-surface-raised`, 2 px decorative border, radius 14; portrait 80, name 30 px bold + " · archetype" muted, HP line 26 px, state line 26 px (💤 Waiting / ✍️ Thinking… / ✅ Ready in `--color-ok` / ▶ Your turn / ⏳ Next / 👀 Watching / 👀 Listening / 🔦 Spotlight). Active (combat): lifts 16 px, 3 px `--color-rule` border + glow; others 60% opacity. Monster card: `--color-surface`, dashed, smaller (64 portrait, 24 px name), condition in words (💪 Fine / 😵 Wobbly / …). Open seat: dashed, "＋ Seat 4 is open · Scan the QR to join". Mock: `table` both states.
- **Waiting row (TV)**: 76 px ring draining over 60 s with the seconds as text inside, "Waiting for: Bramble" 32 px bold, "· 2 of 3 ready" muted. Combat: "⚔️ Wren's turn!" banner (display font 48 px × scale, accent fill) + "Order: Wren → Bramble → Pip → Goblins". Mock: `table`.
- **Join card (TV)**: QR (132 px, `--color-text` background, `--color-bg` modules), "📱 Join on your phone", 4-letter code in 64×76 tiles with gold border, the join URL in muted 20 px. Mock: `table` explore.
- **Chapter map**: SVG in a panel; dotted gold path, visited markers (surface-raised circle, gold ring), current location (accent circle + 📍), place names 20 px bold, undiscovered area under a blurred fog with "?" marks. Mock: `table`.
- **Mic button** (`/seat`): 140 px circle, radial `--color-focus` → `--color-accent`, 8 px accent halo, 🎤 44 px + "Tap to talk". Listening: the halo pulses (static ring with reduced motion) and the label reads "Listening… tap to stop". Locked: 72 px, icon only. Mock: `seat`.
- **Transcript**: sunken box, 2 px strong border; recognized text 18 px, editable; ✏️ Fix a word, 🗑️ Clear (sm). Locked: note "Sends when it's your turn". Mock: `seat`.
- **Bottom tabs** (`/seat` phone): 4 equal tabs in a surface strip, 60 px high, icon 22 px over a 14 px label; active = raised fill + 3 px gold underline. 🎤 Turn (default) / 🎲 Dice / 🧙 My hero / 📜 Story. Tablet (≥700 px): Turn column (380 px) always visible; the other three become a 56 px segmented control in the right column. Mock: `seat` phone, tablet.
- **Combat lock card**: panel, 2 px gold border, `role="status"`: "⚔️ Bramble's turn" (display), "You're next!" 20 px bold, order pills (current = accent fill, you = 2 px focus border). Drafting stays enabled; potion / token / companion buttons and "🔒 Send on your turn" disabled. On your turn: "Your turn!" banner for 1.5 s + 200 ms vibration. Mock: `seat` locked.
- **Stat tiles** (My hero): 3 tiles, 28 px value over 16 px label (💪 Strong / 🏃 Quick / 🧠 Clever); HP row with bar and 🛡️ Defense; moves list with use pips (14 px circles, gold filled = available); gear line. Mock: `seat-tablet`.
- **Inspector block** (landing under-the-hood and live numbers): `--insp-bg`, radius 20, 1 px `--insp-border`; 12 px mono uppercase label, h2 in body font, cards in `--insp-surface` radius 14. Mock: `landing-v2-desktop-1440`.
- **Clip** (landing): a panel replaying ~12 s of the demo replay file (narration, chips, buttons), no backdrop, caption "Demo replay · 12 s loop, muted" (never "real" while the file is a fixture), one 48 px Pause/Play toggle (`aria-pressed`) inside the panel's bottom-right padding. Static first frame (opening paragraph only, no chips or buttons) with reduced motion and after Pause. Mocks: `landing-v2-desktop-1440`, `landing-v2-states` E.
- **World picker** (landing hero): `role=radiogroup` "Pick a world" + hint "· reskins this page" (14 px muted). Three chips (48 high, radius 999, 2 px `--color-border-strong`, icon + skin name): fantasy 🐉, pirates ⚓, sci-fi 🚀. Selected (`aria-checked`) = **inverted**: `--color-text` fill, `--color-bg` text, leading ✓; never gold, so it can't be confused with the focus ring or the primary button. Hover (pointer only): `--color-surface-raised` fill, `--color-text` border. Arrow keys move and select (roving tabindex). **More worlds ▾**: a menu button after the chips (`aria-haspopup="listbox"`, `aria-expanded`), dashed 2 px `--color-border-strong`, radius 12, transparent; opens a listbox of the other 7 skins below it (phone: bottom sheet); arrows move, Enter/Space picks, Esc closes and returns focus. The active skin's option is inverted with ✓ (`aria-selected`); while one of those is active no chip is checked. Picking sets `data-skin` on `<html>` (session only; not stored, not passed to `/demo`). Mock: `landing-v2-states` C.
- **Button, secondary xl** (landing): 64 high, 2 px `--color-border-strong`, `--color-bg` at 55% (it sits on art), 18 px bold; hover `--color-surface-raised` + `--color-text` border. Primary hover: `--color-accent-hover`. Buttons size to their content with equal padding (28 / 32 px with a leading icon) and center it; phone Play is full width. Mock: `landing-v2-states` C2.
- **Trace card** (landing): the 🔧 panel's totals card (turns, cost, strikes) and turn cards (first expanded, the rest collapsed) read-only, in the inspector register, from the replay file's `trace`; a link "Open the full 🔧 panel in the demo →". While the clip shows a chip, its tool row is tinted (`--insp-accent` 12%) and the chip gets a 2 px `--insp-accent` ring. Phone: a 56 px disclosure button under the clip, "🔧 Show this turn's trace" + "2 tools ▾" (`aria-expanded`), expanding the same turn card. Mock: `landing-v2-desktop-1440`, `landing-v2-phone-390`.
- **Architecture diagram** (landing): HTML + inline SVG arrows, text selectable. ≥1024 px: 6 equal nodes in a row (01 Player action, 02 Claude (LLM), 03 Typed DM tools, 04 Rules engine, 05 Player projection, 06 TV + phones; mono 12 px step, 16 px bold title, 14 px muted detail with fixed line breaks so no token wraps); every node the same style. State arrows solid `--insp-accent`; the reject loop solid `--insp-reject` from 04 back up to 02 with the pill "✋ rejected: reason goes back to Claude, state unchanged"; the narration lane dashed `--insp-ok` from 02 under the row to an "Output check · pass → shown + spoken" node, then up into 06. A legend row names the three. Under it three callouts (4 px colored left edge): Hard cost caps (at 02, blue, link "Caps in code on GitHub →"), Rules in code, not in the prompt (at 04, amber, link to the demo's 🔧 panel), Evals on every prompt change (green, link `/lab`). <1024 px: nodes stack vertically with ↓ arrows; callouts sit under their node (caps and a "Narration takes the other lane" callout under 02, the reject callout "↩ back to 02" under 04, evals after 06). Mocks: `landing-v2-desktop-1440`, `landing-v2-tablet-820`, `landing-v2-phone-390`.
- **Stat tiles (landing live numbers)**: inspector cards, radius 16, 24 px padding; 13 px mono uppercase label. Eval rows: status (✓ pass in `--insp-ok` / ✗ miss in `--insp-reject`, icon + word), label 16 px over its gate ("hard gate · 100%", "soft gate · ≥95%") in 12 px mono muted, and the result as a fraction `k/n` (never a bare percentage), hard gates first, 1 px `--insp-border` between rows. Caps rows: category bold, caps right-aligned, a 4 px bar of spent/lifetime cap, "spent $x.xx" in 12 px muted. Mock: `landing-v2-desktop-1440`.

## Screens

Mocked: landing, `/demo/play` (4 states, 2 skins), `/table/:id` (explore, combat), `/seat` (phone explore, phone locked, tablet). Not mocked: every other route. Those are built from the components above in the same register (storybook for kids' and visitors' play surfaces; plain storybook surfaces with body-font headings for parent and admin screens), one column at ≤700 px, and get a Kim check on look.

### `/` Landing (v2)

- Mocks: `mocks/landing-v2-*.jpg` (list under Source). Figma "Landing v2" is the reference for exact positions; this section wins where they differ.
- Breakpoints: phone <700 (390 and 360 designed), tablet 700–1023 (820 designed), desktop ≥1024 (1280 and 1440 designed). Content max width `--landing-max` 1248 (1152 at 1280); gutters 96 (1440), 64 (1280), 48 (tablet), 16 (phone). Sections start 120 px apart on desktop, 64 on phone; the clip sits 48 px under the hero.
- Order: ① hero → ② clip + trace → ③ how a session works → art interlude band → ④ under the hood (diagram + callouts) → ⑤ live numbers → ⑥ invite note + footer.

**① Hero** (full-bleed, `min-height: 100svh`, min 760, max 1000 on desktop; grows instead of clipping at `--text-scale` 1.5):
- Art: three stacked layers of the active skin from `public/landing/<skin>/` (`plate.webp` cover-fit; `creature.webp`; `characters.webp`), `alt=""` (decorative). Desktop at 1440×900 (scale with the hero box, anchored right): creature x 880 y 70 w 560 (pirates 820/40/500, sci-fi 860/70/560); characters x 590 y 553 w 560 (pirates 780/363/680, sci-fi 640/543/660, may run past the bottom). Tablet 820: plate 1152×720 at x −260; creature x 380 y 70 w 440; characters x 40 y 420 w 420; art fades into `--color-bg` by y 840 and the copy starts at y 620. Phone 390: art box 440 high, plate right-aligned (782×440), creature x 140 y 56 w 250, characters x −4 y 236 w 240, copy from y 300; 360: art 380 high, copy from y 232.
- Scrims (all `--color-bg` at the given alpha): `--landing-scrim-x` 90deg 0.94 at 0 → 0.86 at 34% → 0.55 at 52% → 0 at 68% (desktop only); `--landing-scrim-top` 180deg 0.85 → 0 over 160 px (120 on phone); `--landing-scrim-bottom` 0 → 0.85 at 70% → 1 over the hero's last 260 px; phone `--landing-scrim-phone` 0 → 0.85 at 55% → 1 at 80%, from y 200.
- Skins without art (the 7 theme skins): their palette and display font over `public/landing/plate-blur.webp` (cover, the same scrims), no creature or characters.
- Nav (64 high): "QuestPal" in the display font 28 px; desktop and tablet links How it works (anchor to ④), GitHub, /lab (16 px, underlined, 48 px targets); right: an opaque pill "Family login" (`--color-bg` at 85%, 2 px `--color-border-strong`; a bare link over the art measured 2.8–4.0:1). Phone: logo + pill "Log in" (`aria-label="Family log in"`), no other links.
- Copy (desktop column 660 px): ornament (`--ornament`); h1 "Claude is the Dungeon Master." (`--text-display-hero` 72 × `--font-display-scale`, line height 1.04; phone 40; at `--text-scale` 1.5 it caps at 88 via `min()`); pitch 22 px / 1.45 (phone 18) "Claude tells the story. A pure, seeded rules engine owns every hit point, coin and roll, and changes them only through typed tools."; buttons: primary xl "▶ Play the demo" (→ `/demo`) + secondary xl "How it works ↓" (desktop and tablet only); meta 16 px muted "~8 min · no sign-up · made for your phone"; world picker. No scroll cue. Phone: Play full width.
- Fold checks: 1280×800 the picker ends by y 668; 390×844 the picker row ends by 734; 360×640 Play ends by 559.

**② Clip + trace**: eyebrow "SEE IT PLAY", h2 (`--text-display-section` 44 × scale; phone 28) "Watch a turn, then read its trace.", lede "The clip replays a demo session with the game's own components. Beside it is the 🔧 panel's trace for the same turns: tokens, cost, every tool call and the guard's verdict." Desktop: clip panel 680 wide + trace card filling the rest, equal heights. Tablet and phone: clip, then the trace disclosure.

**③ How a session works**: eyebrow, h2 "One TV, a phone per kid, one referee." (one line on desktop), lede "The family plays together in the room. Claude runs the table; the code keeps everyone honest." Three steps, each a painted spot (`public/landing/steps/{tv,phones,engine}.webp`, same art in every skin), a numbered gold dot on a dotted gold path (desktop), a display-font title and 16 px muted body: 1 "The TV tells the story" / "Claude narrates on the shared screen and reads it aloud, with the map and the party's hit points beside it."; 2 "Kids act on their phones" / "Each kid joins with a 4-letter code, says or taps what their hero does, then taps Ready. No app to install."; 3 "The engine keeps score" / "Claude asks for a roll; the engine checks the request, rolls with a seeded RNG and updates HP, gold and items, or rejects the move." Desktop 3 columns, phone rows (spot 120 left, text right).

**Art interlude band** (1440×360, phone 390×240): the active skin's plate cropped to its lower middle, under a scrim `--color-bg` 1 → 0.55 at 30% → 0.55 at 70% → 1; centered ornament, display line "Behind every roll, one pure function." (40 / phone 26) and "Same state, same command, same seed: same result." (20 / 16 muted). Skins without art use the blurred plate.

**④ Under the hood** (inspector block): label "UNDER THE HOOD · ONE TURN", h2 "The LLM narrates. Code enforces.", lede "Model text never sets state. Every change to HP, gold, items or location is a typed tool call that packages/rules checks, and every screen renders only engine state." Then the architecture diagram and its callouts (Components). Callout copy: caps "Every call reserves its worst case under a lock, then settles from real usage. A capped category refuses before it calls. Kill switch included." + mono "demo: $0.30/session · $1.50/day · $45 lifetime" (from `CAPS`, never typed in); rules "Ask the DM for 1000 gold: the engine rejects the tool call, Claude gets the reason, and the story moves on without the gold." + "same state + command + seed → same result"; evals "Reading level, kid safety, spoilers, injection and tool accuracy are scored in CI; the latest run is below." + "hard gates 100% · soft gates ≥90–95%". This replaces v1's separate "How it's built" block.

**⑤ Live numbers** (`GET /api/lab`, rendered on the server, revalidated every 60 s; spec §13): eyebrow "LIVE FROM GET /api/lab", h2 "Numbers, not adjectives.", lede "Straight from GET /api/lab, the endpoint behind /lab: the newest eval run, the hard caps and what has been spent against them."; right of the header "updated HH:MM UTC · cached 60 s" (the render time) and "Every suite on /lab →". Desktop: eval tile left, right column = caps tile over two small tiles; all bottoms aligned. Phone: stacked, the two small tiles share a row.
- Eval tile "LATEST DM EVAL RUN · SMOKE": meta "<suite> · <model short> · <gitSha 7> · <Mon D>"; rows from the `dm-smoke` suite's `versions[0].scores` (`k = round(value × n)`), labels and gates from `EVAL_METRICS`, only metrics present, hard gates first; misses shown as they are (Kim, 2026-12-07). Caption "A smoke run is 1–4 cases per gate, so one miss is a big share. A hard-gate miss fails the run in CI; the full suites and their history are on /lab."
- Caps tile "HARD CAPS · CHECKED BEFORE EVERY CALL": demo "$0.30 / session · $1.50 / day · $45 lifetime", family, testing, reserve lifetime caps from `capUsd` (demo's session and daily caps from `CAPS`, which moves from `apps/api/src/spend/caps.ts` to `packages/shared` so the web app reads the same constants; the API re-exports it), each with its bar and "spent $x.xx" from `spend[]`.
- "TESTING BUDGET USED": `$x.xx` (36 px mono) of `spend[testing]`, caption "of $19 lifetime, every eval run so far".
- "COST PER DEMO PLAY": `measurements[caching].measures["usd-per-session"].after` with "was $X before prompt caching · n sessions"; missing → "Not measured yet" (22 px muted) + "Measured after prompt caching (§8). Until then this tile shows how it will be measured, not a number."
- Fallback (the fetch fails, times out after 2 s, or the build can't reach the API): one inspector panel "LIVE NUMBERS ARE OFFLINE" / "The numbers service didn't answer, so here is what doesn't need it." with the caps from `CAPS` and links "Try /lab →", "Eval suites on GitHub →". Mock: `landing-v2-states` A, B.

**⑥ Invite note + footer**: panel "👪 Family accounts are invite-only. The demo is open to everyone." + primary xl Play the demo, over the plate band at 60% opacity; footer: logo, links GitHub, /lab, Campaign Workshop, Privacy (48 px targets).

**Motion** (all off under `prefers-reduced-motion: reduce`: static art, instant skin swap, clip paused on its first frame):
- Parallax on scroll: plate 0.2×, creature 0.5×, characters 0.9× (transform only, `requestAnimationFrame`, stops when the hero leaves the viewport); the interlude plate 0.3×.
- Ambient particles: fantasy embers drift up, pirates spray and sparks, sci-fi star motes twinkle; ≤40, 12–20 s loops, paused while the tab is hidden. Not on the 7 theme skins.
- Skin switch: colors swap at once (variables); art layers crossfade `--dur-crossfade` 600 ms with `--ease-out`.

**Performance**: only the active skin's three layers load (the plate with `fetchpriority="high"`; one file per layer, ≤300 KB, no `srcset`); other skins' layers prefetch on chip hover or focus. The display font of a skin loads only when picked (existing rule).

**New tokens** (add to `tokens.css` and `tokens.md`): `--text-display-hero` 72px, `--text-display-section` 44px (both ≥1024 px, × `--font-display-scale`), `--landing-scrim-x`, `--landing-scrim-top`, `--landing-scrim-bottom`, `--landing-scrim-phone` (values above), `--color-accent-hover: color-mix(in oklab, var(--color-accent) 88%, white)` (base layer; `--color-on-accent` on it must stay ≥4.5:1 in every skin: add the pair to the contrast check), `--dur-crossfade` 600ms, `--landing-max` 1248px. Layout literals outside the 4 px scale (96/64 gutters, 120 section gap) are landing-only and named in `landing.css`.

**Contrast** (measured on the art with the text hidden, 2026-12-07): nav links 14.3–16.3:1, pitch 6.6–10.7:1, h1 8.2–14.3:1 across fantasy, pirates, sci-fi at 1440; tablet h1 11.6, pitch 14.9; 360 h1 9.3, pitch 14.8; Family login pill 12.8–14.9; selected chip 14.9; `--color-on-accent` on `--color-accent-hover` (fantasy) 14.1. Any art or scrim change re-measures these.

- States: demo paused → Play still links to `/demo` (F26 redirects to `/demo/paused`). Live-numbers fallback (above). Clip paused and reduced motion (Components).

### `/demo` Theme pick, `/demo/heroes` Hero pick, `/demo/end`, `/demo/paused`

- Mock: none. Theme pick: three full-width cards (skin display font for the title, one-line hook, "~8 min"), each in its own skin's palette. Hero pick: 4 hero cards (portrait, themed name, archetype, stat line, one move), rename field (≤20 characters), reading-level segmented control (6–8 / 9–10 / 11–12, default 9–10), privacy line + link, xl "Start adventure" (primes speech). End card: ornament, recap paragraph, stats grid in the inspector register (turns, tool calls, rejections, cost), xl "Play another", links. Paused: "The dragon is napping" (display), when it returns, the recorded replay in the solo layout (read-only, 🔧 panel available), links.

### `/demo/play` Solo layout (phone)

- Mock: `mocks-src/demo-play.html`, states default, streaming, roll, panel; skins fantasy and pirates.
- Layout (top to bottom, 16 px padding, 12 px gaps, full viewport height, no page scroll): header; narration panel (flex 1, scrolls inside); sheet bar; controls (2–3 suggestion buttons + the Try chip after turn 3, or the roll card); text input row. Desktop (≥1024): the same column at max 520 px wide, the 🔧 panel as a 420 px side panel.
- Hierarchy: story text is largest and central; the primary action (roll button) is the only accent-filled control.
- States: opening ("The DM is setting the scene…" with the quill), streaming, retracted ("The DM rewrote that."), roll requested, waiting for the server, error ("The DM needs a snack break" + Retry), 2-strike in-story warning, session cap reached (closing scene then redirect to `/demo/end`), paused (redirect to `/demo/paused`).

### `/table/:id` TV table

- Mock: `mocks-src/table.html` at 1920×1080, explore and combat.
- Layout: grid rows header / main / waiting row / party strip; 36–48 px padding; main = narration panel + 600 px side column (chapter map, last roll, join card in explore). Header: display title, chapter name 26 px muted, "🔊 Reading aloud" and "🔁 Hear again" buttons (64 high, 26 px).
- States: lobby (big QR + code, empty seats), DM writing (quill over the ornament + "The DM is writing…" in `--color-rule`), typewriter reveal at 40 cps with the spoken sentence underlined (3 px gold), exploring (waiting row), spotlight, combat, big center die for 2 s, chapter end, "Last time on…" recap, session ended.

### `/join/:code`

- Mock: none. Phone column: table title, "Pick your hero" list of empty seats (portrait, name, archetype) or "Create a hero" (archetype cards, name, look, pet name for the Sharpshooter); xl confirm. Wrong or expired code: a friendly message and a code field.

### `/seat` Player device

- Mock: `mocks-src/seat.html`; phone explore, phone combat-locked, tablet (820×1180).
- Layout: header (portrait 52, "Wren · Ranger", stat line HP / Gold / Tokens, "● Live" pill); Turn tab: DM-asks card ("📜 The DM asks everyone: What do you do?", time left, who is thinking), mic, transcript, suggestion buttons, spacer, xl "✅ I'm ready!"; bottom tabs. Tablet: two columns (380 px Turn column, segmented control + panels on the right).
- States: connecting / reconnecting ("● Live" turns to "○ Reconnecting…"), mic off by the parent's setting (mic hidden, text field instead), listening, recognized, ready (button becomes "✅ Ready! Tap to change"), combat-locked (drafting allowed), your turn (banner + vibration), roll requested (roll card in the Turn tab), level-up choice, knocked out ("💫 Knocked out: a friend can help you up"), session ended.

### Parent and admin screens

`/login`, `/invite/:token`, `/family`, `/family/kids/:id`, `/family/library`, `/family/generate`, `/family/transcripts`, `/admin`, `/lab`, `/workshop`, `/privacy`.

- Mock: none. Fantasy skin surfaces, headings in the body font (bold), forms built from Input and Button, lists as cards. `/lab`, `/workshop` and `/admin` data (scores, traces, spend) use the inspector register for tables and numbers. `/admin` is phone-friendly: kill switches as large toggles with a text state ("Demo: ON").

## Targets

Viewports: phone 360×640 and 390×844 (primary), tablet 820×1180 (≥700 px = tablet layout), desktop 1280×800, TV 1920×1080 (table only). Browsers: Safari iOS 17+, Chrome Android (last 2), desktop Chrome, Firefox, Safari (evergreen); table: desktop Chrome on a laptop or a cast tab (supported), smart-TV browsers best effort. Motion: tokens in `tokens.css` (`--ease-out`, `--ease-press`, `--dur-*`, `--typewriter-cps`); with `prefers-reduced-motion: reduce` there are no fades, typewriter, tumble or press-in, demo text appears a sentence at a time, the TV shows whole replies, and dice results use a 150 ms fade.

## Definition of done for UI

- Matches the mock's structure and hierarchy at every target viewport, with no horizontal scroll (the TV at 1920×1080 never scrolls the page).
- Only tokens from `tokens.css`; every skin passes `contrast.py` with 0 failures; text ≥4.5:1, controls and large text ≥3:1.
- Every interactive element has the 3 px focus ring and a ≥48×48 px target (`--tap-min`).
- Color is never the only cue: chips, states and HP always carry icon + word + number.
- Empty, loading, error and reconnecting states exist where the screen has data or a connection.
- Reduced motion honored; `aria-live` announces whole replies only; icon buttons have `aria-label`, toggles `aria-pressed`.
- US English copy, kid-safe wording on every kid-facing message.
