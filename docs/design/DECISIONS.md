# QuestPal — Design decisions

Status: steps 1–7 done, 2026-12-05. Deliverables: `design/mocks/*.png`, `design/tokens.md`, this file. Figma file: "QuestPal — UI mocks"
(Kim's team drafts), https://www.figma.com/design/J2uC2Abq3pDXbreMS7UtHj

Entries marked **SPEC CHANGE** change or add to SPEC.md. All of them were folded into SPEC.md
on 2026-12-05 (§4.1, §4.6, new §4.8, §9.1a, §9.2, §14 row 9b).

## Working setup

- Source of truth for the look is HTML/CSS driven by the token CSS variables; PNGs in
  `design/mocks/` are rendered from it (`design/mocks-src/render.sh`). Figma holds the
  explorations, the wireframes and editable captures of the hi-fi HTML. Tokens live in
  `design/tokens.md`; they are not yet Figma variables.
- One Figma file, one page per phase: 00 Cover, 01 Directions, 02 Wireframes, 03 Hi-fi ·
  Fantasy, 04 Pirates proof, 05 Tokens + contrast.

## Step 2 — Feel and references (Kim, 2026-12-05)

| # | Question | Decision |
| --- | --- | --- |
| V1 | What "fun for a 9-year-old, credible to a hiring manager" means | **Crafted storybook.** Picture-book / board-game-box craft: warm surfaces, confident display face for headings, chunky but tidy controls, restrained layout. Credibility comes from polish, not grown-up minimalism. |
| V2 | Light or dark | **Dark everywhere** (phones, tablets, TV). Kept warm (lamp and candle tones, not black-blue) so it stays storybook and is not spooky for 6–8. One surface scheme per skin. |
| V3 | Where engineering credibility shows | **Landing page + 🔧 panel only.** Play screens stay pure storybook. The landing page's 3 engineering highlights and the 🔧 panel use a separate monospace "inspector" register. |
| V4 | Icon rendering | **Bundled emoji + skin SVGs.** Core state icons (❤️ 🪙 ⭐ 🎲 and a few more) come from one bundled open-licensed emoji set as SVG (Noto or Fluent), identical on TV and phone. Each skin's icon set is a small SVG set (archetypes, map markers, ornaments) in that skin's style. |
| V5 | Mood reference | **Lantern-lit picture book:** hand-inked borders, warm lamp glow, paper grain on deep ink; chips like wax seals or stamped labels; dice like carved bone or wood. |
| V6 | Spelling | **US English** in all UI copy (matches the Handbook and Dragonfall Keep content). |

## Step 3 — Visual direction (Kim, 2026-12-05)

Three directions drawn on Figma page "01 Directions": A Lamplit Page, B Candle & Ink, C Paper
Lantern. **Chosen: a merge.**

| # | Decision |
| --- | --- |
| V7 | **Base = B "Candle & Ink"** surfaces: dark leather panels on ink night, cream text, gold-leaf rules and ornaments at chapter breaks, candle vignette, wooden d20 with gold numerals. |
| V8 | **Fantasy display font = Fraunces SemiBold** (from A), replacing Uncial Antiqua, which wrapped the title and read poorly. Headings only. |
| V9 | **Event chips = color-coded wax seals** (from C's color-coding): ❤️ HP red, 🪙 gold amber, 🎲 dice blue, ⭐ tokens violet, plus types added in step 4. Always icon + word + number, so color is never the only cue. |
| V10 | Body font is **Atkinson Hyperlegible Next** (the 2025 successor of Atkinson Hyperlegible, same Braille Institute design, more weights). |

**SPEC CHANGE (V10):** D19/I1 names Atkinson Hyperlegible; use the "Next" family.

**SPEC CHANGE (V2):** SPEC.md doesn't state a color scheme; add "dark surfaces on every
route, one scheme per skin" to §13 / D18-H12.
**SPEC CHANGE (V4):** D19/I3 lists emoji; add "rendered from a bundled SVG emoji set, not the
OS emoji font" (the asset license goes in the credits).
**SPEC CHANGE (V6):** resolves BOOTSTRAP-PREP §1.5 locale question: US English.

## Step 4 — Interaction details (Kim, 2026-12-05)

### I-1 Narration reveal
- **Demo (stream-then-retract, C6):** words fade in as they stream (per word batch, ~120 ms),
  with a gold quill caret at the end. If the output check fails, the streamed paragraph fades
  and collapses and the safe redirect replaces it, with a small line "The DM rewrote that."
  The verdict is in the 🔧 panel. Read-aloud never starts on unchecked text.
- **Family TV (generate → check → reveal, D15):** while waiting, a quill draws across the
  chapter ornament with "The DM is writing…". The reply then types out at 40 characters per
  second. Speech starts at the same moment and runs independently; text may run ahead.
  Where `speechSynthesis` fires boundary events, the sentence being spoken gets a gold
  underline (progressive enhancement).
- **Everywhere:** tap the narration to reveal the rest at once. The view auto-follows new
  text unless the reader has scrolled up; then a "↓ New story" pill appears. `aria-live`
  announces complete replies only, never word by word.
- **Reduced motion:** no fade and no typewriter. Demo text appears a sentence at a time; the
  TV shows the whole reply at once.

### I-2 Event chips
- A chip appears inline in the text where its tool result lands in the stream, with a 180 ms
  wax-seal press-in (reduced motion: it simply appears).
- Types: ❤️ HP (red), 🪙 gold (amber), 🎲 dice (blue), ⭐ Hero Token (violet), 🎒 item (green),
  🗺️ discovery (teal), ✋ rejected by the rules engine (gray, kid-safe words: "✋ No magic gold.
  The rules say no!").
- Always icon + word + number. The hero's name is included when it isn't the viewer's own
  hero ("❤️ Bramble HP −2").
- The matching sheet-bar value glows in the chip's color for 2 s (B8 "state changes flash").
- Chips are plain labels. They become tappable only while the 🔧 panel is open, and then jump
  to that tool call.

### I-3 The roll
- The roll card replaces the suggestions: "🎲 Roll d20 + Quick (+3)". The target is not shown
  before the roll.
- Tapping starts the tumble at once. It lands when the server result arrives (minimum 700 ms);
  after 3 s it shows "Rolling…" as text.
- Result: "14 + 3 Quick = 17 · Need 10 · Success!", then it becomes a 🎲 chip. A natural 20 gets
  a gold-leaf burst and "Amazing!"; a natural 1 gets a wobble and "Oops, something silly!".
- Advantage: two dice; the higher is highlighted and the lower grayed out.
- After a failed roll with ⭐ left, the device offers "⭐ Use a Hero Token to reroll?".
- Reduced motion: the number appears with a 150 ms fade. The result is always text, and it is
  announced.

### I-4 TV turn and spotlight cues
- **Exploring:** "Waiting for: Wren, Bramble" above the party strip, with a draining 60 s ring
  showing the seconds as text. Each hero card shows icon + word: 💤 Waiting / ✍️ Thinking /
  ✅ Ready.
- **Combat:** the strip follows turn order, with monsters at the end and their condition in
  words ("😵 Wobbly"). The active card lifts and gets a gold border, with a "⚔️ Wren's turn!"
  banner; the others dim to 60%.
- **Spotlight:** the addressed card glows with "🔦 Spotlight: Wren"; the others show
  "👀 Listening".
- **Big dice:** a large die in the center for 2 s, then it shrinks into its chip.

### I-5 Combat lock on devices
- When it isn't your turn, the controls become a card: "⚔️ Bramble's turn. You're next!", with
  the order Wren → Bramble → **You** → Goblins.
- **Drafting while locked is allowed:** mic and text work, the draft shows "Ready to send when
  it's your turn", and Send is disabled until the turn.
- On your turn: a "Your turn!" banner for 1.5 s, a 200 ms vibration where supported, and the
  controls unlock.
- Tabs (Dice / My hero / Story so far) stay usable. Device actions (potion, token, Shield Up)
  only on your turn.

### I-6 Read-aloud state
- The 🔊/🔇 toggle sits in the header: a 48 px icon on phones, icon + word on the TV
  ("🔊 Reading aloud" / "🔇 Quiet"). While speaking, it shows moving sound waves; a tap stops
  speech at once. If autoplay is blocked: 🔇 plus a "👆 Tap to hear the DM" hint (D30). With no
  voices available, the toggle is hidden (D30).
- **🔁 Hear again** on the newest DM reply (TV and demo) re-speaks it.

### I-7 🔧 Under-the-hood panel
- On phones, a bottom sheet with two heights (40% peek, 90% full); on desktop, a 420 px side
  panel.
- Its own "inspector" register: neutral slate colors and JetBrains Mono at 15 px, the same in
  every skin, so it reads as clearly separate from the story.
- **Session totals** stick at the top: turns, tokens (in / cached / out), cost, average latency,
  rejections, strikes.
- **One collapsible row per turn,** newest first and expanded, e.g.
  `T4 · sonnet-5.5 · 1.2 s · $0.004 · 2 tools · 1 ✋`. Expanded, it shows: tokens with a bar for
  the cached share; time to first token and total; tool calls (arguments as collapsed JSON with
  a copy button, the result, and engine ✓/✋ with the reason); guardrail verdicts; retrieved
  memories; prompt version.
- Sending "🔧 Try: ask the DM for 1000 gold" opens the panel's peek at the rejection.
- Strikes show only in the panel. At 2 strikes, one gentle in-story warning appears.

**SPEC CHANGE (I-5):** D13/§4.6 say "only the active device is unlocked". Locked devices may
draft (mic and text); only Send and device actions are locked.
**SPEC CHANGE (I-6):** add "🔁 Hear again" on the newest reply (TV and demo), $0, same
`speechSynthesis` path; it re-speaks only checked text.
**SPEC ADDITION (I-2):** chip types 🎒 item, 🗺️ discovery and ✋ rejected; the sheet-bar glow
lasts 2 s.
**SPEC ADDITION (I-7):** strike count shown only in the 🔧 panel, plus one in-story warning at
2 strikes (C7 doesn't say how strikes are shown).

## Step 5 — Wireframes (Kim, 2026-12-05)

Approved as drawn ("Approve, go to hi-fi"). Changes made in hi-fi, after sign-off:

- **SPEC CHANGE (E3):** `/seat` on a phone gets a 4th bottom tab, **🎤 Turn** (mic,
  transcript, Ready), next to 🎲 Dice, 🧙 My hero and 📜 Story so far. It is the default tab.
  On a tablet (≥700 px wide) the Turn column is always visible and the other three become a
  segmented control beside it.
- **Demo header is one line:** title, then three 48 px icon buttons. The reading level moved
  from a text pill into a compact "📖 9–10" icon button so "Dragonfall Keep" fits at 390 px.
- **Drafting while locked** (I-5) is drawn: a 72 px mic and a draft box reading "Sends when
  it's your turn"; Potion / Token / companion buttons and "🔒 Send on your turn" are disabled.

## Step 6 — Hi-fi (2026-12-05)

- Screens: `/` landing; `/demo/play` default, streaming, roll requested, 🔧 panel open;
  `/table/:id` explore and combat (1920×1080); `/seat` phone explore, phone combat-locked,
  tablet. Pirates skin applied to `/demo/play` default and roll. Stretch screens (`/demo` theme
  cards, `/demo/heroes`, `/demo/end`, `/join/:code`) were not drawn.
- **SKIN DATA ADDITION:** `--font-display-scale` (fantasy 1, pirates 1.2). Pirata One sets
  much smaller than Fraunces at the same px; without a per-skin multiplier, one skin's headings
  are either cramped or tiny. Every skin must provide it (D18/H12 lists the skin fields).
- Inspector key/value rows use 14 px, one step under the panel's 15 px body, so a whole turn
  fits without horizontal scroll. Still ≥4.5:1 (see tokens.md).
- Archetype icons are emoji stand-ins in the mocks (🏹 🛡️ 🔮 🔭). The app uses the bundled
  SVG set (V4).
- Emoji in chip seals: the font stack lists the text font before the emoji font so each
  renderer (browser, Figma) uses its own emoji. Cosmetic for the mocks only; the app ships SVG.

## Step 7 — Contrast (2026-12-05)

68 measured pairs across fantasy, pirates and the inspector: **0 failures** (tables in
`design/tokens.md`, generated by `design/mocks-src/contrast.py`). Rules that came out of it:

- `--color-border` is decorative only. Every control boundary uses `--color-border-strong`
  (3.62:1 fantasy, 4.26:1 pirates).
- Item chip green darkened to #336B3E (was failing at 4.32 / 4.06).
- TV combat dims off-turn cards to 60% opacity; blended text still measures 5.66 / 5.50.
- Any new skin must pass `contrast.py` with 0 failures before it ships.
