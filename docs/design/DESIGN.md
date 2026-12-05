# QuestPal design reference

Build sessions follow this from F01. The mocks in this folder are the visual target; `docs/spec.md` and this file win where they disagree with a mock. Anything not covered here follows the nearest existing component, and a gap is recorded in `docs/DECISIONS.md`.

Source (design pass 2026-12-05, Kim; Figma explorations at https://www.figma.com/design/J2uC2Abq3pDXbreMS7UtHj):

- `mocks-src/tokens.css`: **the source of truth for every token value.** `tokens.md` mirrors it with the contrast tables; `DECISIONS.md` (V1–V10, I-1–I-7) holds the interaction details this file summarizes.
- `mocks-src/mock.css`: component styles the mocks use (all values from tokens).
- `mocks-src/landing.html` → `mocks/landing-phone.png`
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
3. **Inspector** (`--insp-*`): the 🔧 panel and the landing's "How it's built" block. Same in every skin.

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
| Display (headings only) | skin: Fraunces (fantasy), Pirata One (pirates), Oxanium (sci-fi); the seven theme skins in `tokens.md` "Theme skins" | `--font-display-weight` (600 / 400 / 600) | `--text-xl` × `--font-display-scale` for screen titles; landing h1 40 px × scale; TV title `--text-tv-heading` (44) × scale; `--leading-tight` 1.15 |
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
- **Inspector block** (landing "How it's built"): `--insp-bg`, radius 20; uppercase label, h2 in body font, three cards (`--insp-surface`) with a 16 px heading, 16 px muted text and an `--insp-accent` link. Mock: `landing`.
- **Clip** (landing): a panel replaying ~12 s of a recorded demo session (narration, chips, buttons) with a play overlay and the caption "12 s of real play · loops, muted". Static first frame with reduced motion.

## Screens

Mocked: landing, `/demo/play` (4 states, 2 skins), `/table/:id` (explore, combat), `/seat` (phone explore, phone locked, tablet). Not mocked: every other route. Those are built from the components above in the same register (storybook for kids' and visitors' play surfaces; plain storybook surfaces with body-font headings for parent and admin screens), one column at ≤700 px, and get a Kim check on look.

### `/` Landing

- Mock: `mocks-src/landing.html` (phone, 390 wide, full page).
- Layout: nav row (display "QuestPal" 24 px, "Family login" link 16 px muted underlined); hero (ornament, h1 "Claude is the Dungeon Master." 40 px display, one-line pitch 20 px, xl primary "▶ Play the demo", meta line "~8 min · no sign-up · made for your phone"); clip panel; "How it's built" inspector block (three cards: 🧮 Rules in code → 🔧 panel in the demo, 🧪 Evals → `/lab`, 💸 Hard cost caps → GitHub); invite-only note panel; footer links (GitHub, /lab, Campaign Workshop, Privacy) each 48 px tall. Desktop: same column, max width 640, centered.
- States: demo paused → the Play button still shows and leads to `/demo/paused`.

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
