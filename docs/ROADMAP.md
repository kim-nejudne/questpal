# Roadmap

Status: [ ] todo · [~] in progress · [x] done · [!] blocked (see note)

Change markers with `node .claude/scripts/roadmap.mjs mark`. A done item collapses to one line; its details are in PROGRESS.md and git history. Each `Spec:` line cites headings of `docs/spec.md` in `spec.mjs` form: `Heading (Subheading, Subheading)`. A `Gate:` line holds an item out of the queue until Kim approves and runs `roadmap.mjs ungate <ID>`; nothing else removes it.

The milestones follow the spec's build plan (§14), demo first. M1 puts the skeleton live (web on Vercel, API on the droplet, Neon reachable). M2–M5 build the thinnest usable version: a visitor plays a one-shot on a phone, end to end, with the fake LLM in tests and the real one in production (the demo stays switched off until Kim plays it). M6 makes the demo safe to open to the public (the definition of done). M7–M8 add evals and the generation pipeline; M9–M13 the family experience on the TV and devices; M14–M15 polish, operations and the published results. Every feature leaves the app runnable. Build sessions never hold a real key (spec §13.1): anything that needs a real model is proven with the fake and verified as a Kim check.

## M1 — Foundations live

- [ ] F01 Project skeleton, tooling and CI
  - Spec: 13. Tech stack (intro); 4. Screens (4.8 Look); 11. Eval plan (11.3 CI)
  - Depends: none
  - Done when:
    - pnpm workspace with `apps/web` (Next.js App Router, TypeScript, Tailwind v4), `apps/api` (NestJS), `packages/shared`, `packages/rules`, `packages/prompts` and `evals/`, each with a `package.json`; Node 26 pinned (`.nvmrc`, `engines`)
    - `pnpm dev` starts the API on `:3001` and the web app on `:3000`, with Next.js rewriting `/api/*` to the API in development; `pnpm lint`, `pnpm typecheck`, `pnpm test` (Vitest across the workspace), `pnpm format:check` exist and pass; `pnpm build` then `pnpm start` serves both
    - `GET /api/health` returns 200 `{ok: true}` without touching a database; an unknown `/api/` path is a JSON 404
    - `.github/workflows/ci.yml` (rendered by the bootstrap; keep its job name `checks` and step names) runs format check, lint, typecheck and tests on push and pull request, with `pnpm/action-setup` before `actions/setup-node` and `cache: pnpm`, plus a Playwright smoke step after the tests
    - `docs/design/mocks-src/tokens.css` is the web app's token layer (copied to `apps/web/src/styles/tokens.css`, exposed through `@theme inline`); Atkinson Hyperlegible Next, Fraunces and JetBrains Mono load through `next/font/google`; `<html data-skin="fantasy">`; a placeholder landing ("QuestPal is being built") uses only tokens
    - `pnpm playtest <scenario>` runs a Playwright scenario with one isolated browser context per role; `scripts/playtest/smoke.ts` opens the placeholder at 390×844 and asserts no console errors
    - `scripts/autopilot.sh`, `scripts/spec-edit.sh`, `docs/` and `deploy/` from the bootstrap are committed, unchanged
  - Tests: `apps/api/src/health.test.ts` — health is 200 `{ok: true}`, unknown `/api/x` is 404

- [ ] F02 API Docker image and smoke test
  - Spec: 13. Tech stack (intro)
  - Depends: F01
  - Done when:
    - `apps/api/Dockerfile` (from `docs/deploy-kit/Dockerfile.node`, adapted to the pnpm workspace with `pnpm deploy --filter api --prod`): multi-stage, non-root, `HEALTHCHECK` on `/api/health`, Node `--max-old-space-size` below `mem_limit`, stops on SIGTERM in under 5 s; `.dockerignore` excludes `apps/web`, `node_modules`, `.claude`, `docs`
    - `scripts/docker-smoke.sh` (from the kit) builds the image, runs it with the settings in `deploy/compose.deploy.yaml` (port and `mem_limit`), and checks `/api/health`; wired as `pnpm smoke:docker`
    - `scripts/smoke.ts <base-url>` checks `/api/health` and the landing page against any URL; wired as `pnpm smoke`
  - Tests: none beyond the smoke scripts

- [ ] F03 Deploy workflow to questpal.kimnejudne.dev
  - Spec: 13. Tech stack (intro)
  - Depends: F02
  - Done when:
    - `.github/workflows/deploy.yml` from `docs/deploy-kit/deploy.yml`, keeping its job names (`checks`, `droplet`, `vercel`), step names (`build and smoke-test the image`, `vercel build`, the check steps) and its `ABORT:` and `never became healthy` lines, which `scripts/autopilot.sh` matches
    - The `droplet` job builds and smoke-tests the image on the runner, ships it and `.env.example` with `docker save | ssh docker load`, stops before the swap if a required name is unset in `/opt/questpal/.env`, swaps, gates on health and rolls back; the `vercel` job builds `apps/web` with `vercel build` (project root `apps/web`) and deploys it with `--prebuilt --prod`, then runs `pnpm smoke https://questpal.kimnejudne.dev`
    - The kit's npm and Vite assumptions become pnpm and Next.js: `pnpm/action-setup` in every job, `cache: pnpm`, `pnpm install --frozen-lockfile`; the Vercel project's root directory is `apps/web` with the Next.js framework preset
    - `apps/web/vercel.json` (from `docs/deploy-kit/vercel.json`, without its Vite build, output and SPA-fallback lines) rewrites `/api/:path*` to `https://api.questpal.kimnejudne.dev/api/:path*` and sends security headers (CSP: self, the API origin, `challenges.cloudflare.com`; `X-Content-Type-Options`, `Referrer-Policy`)
    - `.env.example` lists the API's names with `# optional` where the app starts without them; the web app's public config is committed in `apps/web/.env.production` (`NEXT_PUBLIC_API_ORIGIN`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` placeholder)
    - `README.md` has the runbook: deploy, rollback (`workflow_dispatch` with a tag; `vercel rollback`), port, env names, break-glass manual steps
    - The autopilot deploys right after this feature; every later feature ships with the final deploy
  - Tests: none beyond the checks the workflow runs

- [ ] F04 Database layer, migrations and env check
  - Spec: 13. Tech stack (intro); 6. Data model
  - Depends: F03
  - Done when:
    - `apps/api/src/config/env.ts` parses the env once with Zod and throws `Invalid environment: <NAME> <problem>` (never the value); required `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `BETTER_AUTH_SECRET`, `COOKIE_SECRET`, `WEB_ORIGIN`; every other name optional; `.env.example` updated
    - Drizzle with postgres.js in production and PGlite (with `vector`) in tests and dev (`DATABASE_URL=pglite://memory` or a file path); a test helper gives each test file a fresh migrated database
    - The first migration creates `flags` (seeded `demo_enabled`, `family_enabled`, `generation_enabled` = false) and enables `vector`; the API runs pending migrations at start-up over `DATABASE_URL_UNPOOLED` under a Postgres advisory lock, before it listens
    - `GET /api/health/db` runs `select 1` and returns `{ok: true, db: true}` or 503; `/api/health` still never touches the database
    - `pnpm smoke` also checks `/api/health/db`
  - Tests: `env.test.ts` — malformed and missing values throw the exact message without the value; `migrate.test.ts` — migrations apply twice without error and seed the flags off; `health.test.ts` — db health 200 with PGlite, 503 when the pool fails

## M2 — Campaign data and rules engine

- [ ] F05 Campaign schema, archetypes and age targets
  - Spec: 5. Campaign format (5.1 Principles, 5.2 Schema); 2. Users (2.2 Designed-for audience)
  - Depends: F01
  - Done when:
    - `packages/shared/src/campaign.ts` holds the Zod `Campaign`, `TypedEffect` and `TypedMechanic` schemas exactly as §5.2, with exported TypeScript types
    - `packages/shared/src/archetypes.ts` holds the fixed archetype table (stats, HP, defense, move mechanics); `age-groups.ts` the three age groups' reply length, word cap, FK grade, scariness and difficulty targets
    - `z.toJSONSchema(Campaign)` produces a schema with no `any`
  - Tests: `campaign.test.ts` — a minimal valid one-shot parses; each `TypedEffect` and `TypedMechanic` variant parses; wrong enums and missing `public`/`dmOnly` splits are rejected

- [ ] F06 Themes data
  - Spec: 10. Safety and privacy (10.1 Content policy); 5. Campaign format (5.1 Principles)
  - Depends: F05
  - Done when:
    - `packages/shared/src/themes.ts` defines the 10 launch themes plus "Other…": id, display name, kid-safe framing and safety rules (§10.1 table), archetype themed names for all four archetypes, a monster style guide line, and the skin id (`fantasy`, `pirates`, `scifi`; the other themes map to the nearest of these until M14)
    - A theme lookup returns the closest base skin for a custom theme
  - Tests: `themes.test.ts` — every theme has all four archetype names and at least one safety rule; skin ids resolve

- [ ] F07 Campaign validation beyond the schema
  - Spec: 5. Campaign format (5.2 Schema); 7. AI engineering (7.7 Generation pipeline)
  - Depends: F05
  - Done when:
    - `packages/shared/src/validate-campaign.ts` returns a list of typed issues for: dangling IDs anywhere, a disconnected location graph, archetype stats differing from the table, monster stats outside the bands for chapter level, loot over budget, player-facing text over the age group's FK grade, and the size cap per length (token estimate)
    - `packages/shared/src/readability.ts` computes Flesch-Kincaid grade and word counts (used by evals too)
  - Tests: `validate-campaign.test.ts` — one failing fixture per rule, each producing exactly its issue; `readability.test.ts` — known sentences score within ±0.3 of reference grades

- [ ] F08 Dragonfall Keep campaign fixture
  - Spec: 5. Campaign format (5.3 Dragonfall Keep mapped onto the schema)
  - Depends: F07
  - Done when:
    - `packages/shared/fixtures/dragonfall-keep.json` transcribes `docs/Dragonfall Keep - DM Binder.md` and `docs/Dragonfall Keep - Hero Handbook.md` into the schema: 5 chapters, 6 locations, 8 NPCs, 9 monsters, encounters, items, shop, clues, ending, exactly as the §5.3 table maps them; numbers not in the Binder are recorded in `docs/DECISIONS.md`
    - It parses and passes `validate-campaign` with zero issues; it is a fixture only (not in any library yet)
  - Tests: `dragonfall.test.ts` — parses, validates, has the 5 chapter titles and the 9 monsters with their mechanics from §5.3

- [ ] F09 Rules engine: state, checks and health
  - Spec: 7. AI engineering (7.6 Rules engine); 5. Campaign format (5.1 Principles)
  - Depends: F05
  - Done when:
    - `packages/rules` exports a pure `apply(state, command, rng) → { state, events } | { rejected, reason }` with an injected RNG (seeded for tests, `crypto` in production)
    - Commands: `request_check` (easy = auto-success, no roll), `roll` (server RNG, returns `rollId`), check resolution (d20 + stat vs target by age group, advantage, natural 20/1 events), `apply_damage` (clamped, knock-out at 0), `heal` (source validated, ≤ hpMax), `help_up`, `rest` (short/long, resets per-rest uses on long), both-heroes-down → "rescued or captured" event
    - Rejection reasons are short, stable codes plus a kid-safe sentence
  - Tests: `checks.test.ts`, `health.test.ts` — Handbook examples for each command, seeded RNG, rejections for unconscious heroes, overheal and reused `rollId`

- [ ] F10 Rules engine: combat and monsters
  - Spec: 7. AI engineering (7.5 Tool definitions, 7.6 Rules engine); 5. Campaign format (5.1 Principles)
  - Depends: F09
  - Done when:
    - `start_combat` (encounter in the current chapter, count × party size ÷ 2 rounded up, minimum 1; fixed order heroes then monsters), `resolve_attack` (rollId owned by this hero and round, target in combat, d6 + bonuses), `monster_attack` (its turn, d20 + hit vs defense, `autoMiss` armed), `adjust_encounter` (flee/miss/reinforce ≤1 per fight), `end_combat` (won/fled/surrendered/befriended)
    - Monster behaviour and every `TypedMechanic`: `fleesAtHp`, `surrendersAtHp`, `invulnerable`, `hazardSave`, `rebuild`, `illusionCopy`, `fleeWhenLast`, `fleeFrom`, `advantageToDodge`, `pacifiedBy`
    - Monster condition in words (Fine / Scratched / Wobbly / Ready to run) derived from HP share
  - Tests: `combat.test.ts` — scaling for 1–4 heroes, turn order, each mechanic with a seeded scenario from Dragonfall Keep, out-of-turn attacks rejected

- [ ] F11 Rules engine: moves, items, gold and tokens
  - Spec: 7. AI engineering (7.5 Tool definitions, 7.6 Rules engine)
  - Depends: F10
  - Done when:
    - `use_move` (owned, uses left per `any`/`per-rest`/`per-fight`, valid targets) executing every `TypedEffect`; `give_item`/`remove_item` (catalog and chapter loot budget / owned); `change_gold` (positive ≤ remaining chapter gold budget, negative only via purchase or story cost ≤ owned); `buy_item` (in shop, at a shop location, enough gold); `award_token` (≤1 per hero per 3 rounds); device actions `spend_token` (advantage or reroll), `drink_potion` (own turn), `arm_shield_up`
    - "Ask for 1000 gold" is rejected with reason `over_chapter_gold_budget` and the sentence "No magic gold. The rules say no!"
  - Tests: `moves.test.ts`, `economy.test.ts` — each effect, budget exhaustion, token rate limit, potion only on own turn

- [ ] F12 Rules engine: travel, discovery and level-up
  - Spec: 7. AI engineering (7.5 Tool definitions, 7.6 Rules engine); 4. Screens (4.6 Play)
  - Depends: F11
  - Done when:
    - `move_party` (connected location only), `reveal` (exists, marks discovered), `complete_chapter` (current chapter → level-up flow), `choose_level_up` (+2 max HP automatically, then +1 stat or +1 move use), `remember` (validated text ≤200, emitted as an event)
    - A full scripted walk through Dragonfall Keep chapter 1 with seeded RNG reaches chapter 2 with the expected state
  - Tests: `progress.test.ts` — the scripted chapter 1 run as a snapshot; disconnected moves and unknown reveals rejected

- [ ] F13 Player projection
  - Spec: 5. Campaign format (5.1 Principles); 10. Safety and privacy (10.3 What kids can see)
  - Depends: F08, F12
  - Done when:
    - `packages/shared/src/projection.ts` projects a campaign and a game state to what a player may see: `public` fields only, discovered locations, clues and NPCs only, no monster HP numbers (condition words instead), no `dmOnly` anywhere; events carry `visibility` and are filtered by role (`public`, `hero:<id>`, `dm`)
  - Tests: `projection.test.ts` — every `dmOnly` string of Dragonfall Keep is absent from the projected JSON at every chapter (whitelist test); hero-only events reach only that hero

## M3 — LLM service and spend

- [ ] F14 Prices, spend ledger and caps
  - Spec: 9. Public demo (9.3 Spending protection); 12. Cost model (12.1 Prices used, 12.3 What the budget covers and the caps); 7. AI engineering (7.1 Models and routing)
  - Depends: F04
  - Done when:
    - `packages/shared/src/models.ts` holds model IDs and prices (§12.1) and a `costOf(usage, model)` covering input, 5-minute cache write, cache read and output
    - Tables `spend_ledger`, `daily_rollups`, `llm_calls` (all §7.11 columns); `SpendService.reserve(category, worstCaseUsd, scope)` and `settle(reservationId, usage)` enforce, per category, the lifetime, monthly, daily and per-session caps from §9.3 and §12.3 (demo $45 / $7.50 / $1.50 / $0.30; family $25 with the Opus limit at $20; testing $19; reserve with the $3 generation sub-cap), atomically under concurrency (`SELECT … FOR UPDATE` on a per-category row)
    - Stale reservations (older than 5 minutes) are settled at their reserved amount on start-up and every 5 minutes, and logged
  - Tests: `spend.test.ts` — 50 parallel reservations never exceed a cap (PGlite); settle releases the difference; the sweeper settles stale rows; `models.test.ts` — the §12.2 per-call examples reproduce

- [ ] F15 Prompt files with versions and hashes
  - Spec: 7. AI engineering (7.2 System prompt approach, 7.14 Prompt versioning)
  - Depends: F01
  - Done when:
    - `packages/prompts/` holds Markdown prompt files with front matter (`name`, `version`); a loader returns text plus a content hash; `dm-core.md` v1 written from the Binder's "how to talk", dice, tone, fights and rewards rules, the hard rules, the tool, spoiler, input and emoji rules (§7.2), ~1.5K tokens
    - Prompts for the classifier, output check, rolling summary and recap exist as v1 stubs with their output schemas
  - Tests: `prompts.test.ts` — hash changes when text changes and not when only whitespace at the end changes; every prompt has name and version; `dm-core` stays under 2K tokens by estimate

- [ ] F16 LlmService with fake and live modes
  - Spec: 13. Tech stack (13.1 Fakes and paid runs); 7. AI engineering (7.1 Models and routing, 7.3 Context per turn, 7.9 Caching, 7.11 Observability)
  - Depends: F14, F15
  - Done when:
    - `apps/api/src/llm/llm.service.ts` is the only caller of `@anthropic-ai/sdk`: one client per category key (`ANTHROPIC_API_KEY_DEMO`/`_FAMILY`/`_RESERVE`, all optional: a missing key makes that category "not configured"), `cache_control` on up to 4 breakpoints, streaming, 2 retries with backoff, `max_tokens` 600
    - Every call reserves worst case, settles from `usage`, and writes an `llm_calls` row (category, purpose, model, prompt hash, tokens, cost, TTFT, total, stop reason, tool calls, rejections, verdicts, retrieved fact IDs, error)
    - `LLM_MODE=fake` replays scripted scenarios (`apps/api/src/llm/fake/scenarios/*.json`: tool calls, narration chunks, usage with realistic token counts) chosen by a scenario key, so caps and traces behave as in production; dev, tests and Playwright default to fake
  - Tests: `llm.service.test.ts` — fake mode writes a trace row and settles spend; a capped category refuses before calling; a missing key reports not configured; a live-mode test mocks the SDK at the module boundary and checks `cache_control` placement

- [ ] F17 Kill switches and alerts
  - Spec: 9. Public demo (9.5 Kill switch and fallback); 7. AI engineering (7.11 Observability)
  - Depends: F16
  - Done when:
    - `FlagsService` reads `demo_enabled`, `family_enabled`, `generation_enabled` (cached ≤5 s) and every demo, family and generation request checks its flag first
    - `AlertService` posts to ntfy when `NTFY_TOPIC` is set (fake records in memory otherwise): spend at 50/80/100% of each category (once per threshold), kill-switch changes, error spikes; alert text holds ids, categories and amounts only
  - Tests: `flags.test.ts`, `alerts.test.ts` — thresholds fire once; alert bodies contain no player text (asserted against a fixture with a kid's name)

## M4 — DM turn loop

- [ ] F18 Play data model
  - Spec: 6. Data model
  - Depends: F04, F13
  - Done when:
    - Tables `campaigns`, `campaign_versions`, `guest_sessions`, `playthroughs`, `heroes`, `hero_items`, `game_state`, `events`, `turns` as §6, plus repositories that load a playthrough's state and append events with increasing `eventSeq` in one transaction
    - Game state is rebuilt from events and equals the `game_state` snapshot
    - A small scripted test one-shot (`packages/shared/fixtures/test-oneshot.json`, plain and spoiler-free, not for visitors) seeds as a library campaign in dev and tests
  - Tests: `play-repo.test.ts` — append and rebuild agree; concurrent appends keep sequence order; cascade delete of a playthrough removes heroes, events and turns

- [ ] F19 Context builder and DM tools
  - Spec: 7. AI engineering (7.3 Context per turn, 7.5 Tool definitions, 7.12 Context management)
  - Depends: F16, F18
  - Done when:
    - Tool definitions from Zod (`z.toJSONSchema()`) for every §7.5 tool, including `end_turn` with `choices: { text ≤40, icon: ChoiceIcon }[] ≤3`
    - The context builder emits blocks in cache order (tools, DM core, campaign block with theme safety rules, session block with age targets and one example exchange, memory block placeholder, rolling summary plus last 8 rounds, uncached state snapshot plus `<player_action>`s with rolls) with breakpoints 1–4
    - Player text is wrapped in `<player_action>` with any closing-tag look-alikes escaped
  - Tests: `context.test.ts` — block order and breakpoint positions as a snapshot; injection text cannot close the delimiter; the campaign block of two sessions of one campaign is byte-identical

- [ ] F20 Turn loop
  - Spec: 7. AI engineering (7.4 Turn loop, 7.5 Tool definitions)
  - Depends: F19, F12
  - Done when:
    - `TurnService.run(playthroughId, actions)`: pre-checks (flag, caps), call 1 tool calls through the rules engine (Zod → legality → apply → events, or `is_error: true` with the reason), call 2 narration then `end_turn`, at most 4 calls with `tool_choice` forcing `end_turn` on the last; emoji stripped from narration and choices
    - Writes `turns`, `events`, `llm_calls`; emits an event stream (`narration`, `tool_event`, `state`, `trace`, `done`)
    - With `LLM_MODE=fake`, the test one-shot plays end to end (opening to ending) through `TurnService`
  - Tests: `turn.test.ts` — the fake end-to-end run; a rejected `change_gold(1000)` leaves gold unchanged and yields a rejection event; a 4th call is forced to `end_turn`; narration never states a number the engine didn't produce (fake scenario asserts)

- [ ] F21 Rolling summary
  - Spec: 7. AI engineering (7.4 Turn loop, 7.12 Context management)
  - Depends: F20
  - Done when:
    - When more than 8 raw rounds remain, the oldest 4 fold into a ≤400-token rolling summary with one Haiku call (fake in tests), stored on the session and used by the context builder
  - Tests: `summary.test.ts` — round 13 triggers a fold of rounds 1–4; the summary replaces them in context; the call is traced with purpose `summary`

- [ ] F22 Demo session API
  - Spec: 4. Screens (4.2 Visitor); 9. Public demo (9.1 Experience, 9.6 Guest data)
  - Depends: F20, F17
  - Done when:
    - `POST /api/demo/sessions` (one-shot id, hero choice, optional new name ≤20, age group): checks `demo_enabled`, creates a guest session with a random id in a signed httpOnly cookie, a playthrough with the chosen hero plus one AI companion of a complementary archetype, and returns the projected state
    - `GET /api/demo/session` restores the transcript, projected sheet, pending roll and whether a turn is in flight (refresh, back, second tab)
    - Every body is parsed by a Zod schema from `packages/shared` through a global pipe; unknown keys rejected
  - Tests: `demo-session.test.ts` — flag off → 503 `{paused: true}`; cookie restores the session; a second session's cookie can't read the first

- [ ] F23 Demo turns over SSE
  - Spec: 7. AI engineering (7.13 Streaming); 4. Screens (4.2 Visitor); 9. Public demo (9.1 Experience)
  - Depends: F22
  - Done when:
    - `POST /api/turns` (button choice or ≤280-character text) streams SSE events live; `POST /api/demo/roll` resolves a requested check server-side and returns `rollId` and the result text; the turn and session caps (20 turns or $0.30) end the adventure with a closing scene
    - A turn already in flight answers 409 to a second tab; a turn interrupted by a restart answers "The DM needs a snack break" on retry
  - Tests: `turns-sse.test.ts` — event order narration → tool_event → state → trace → done with the fake; the 20-turn cap triggers the closing scene; 281 characters is a 400

## M5 — Demo UI

- [ ] F24 Design system components
  - Spec: 4. Screens (4.8 Look); 2. Users (2.3 Devices)
  - Depends: F01
  - Done when:
    - Components per `docs/design/DESIGN.md`: Button (primary, xl, icon, sm, try), Panel, Ornament, EventChip (7 types + move), Die (SVG d20), HpBar, Portrait, Icon (bundled Noto Emoji SVG subset for the listed icons and the `ChoiceIcon` set; license file included)
    - Skins switch with `data-skin` (fantasy and pirates token blocks); Pirata One loads only with the pirates skin
    - Text size 100/125/150% per device in `localStorage` sets `--text-scale`
    - A dev-only `/dev/components` page shows every component and state in both skins
  - Tests: `components.test.tsx` — chips always render icon + word + number; icon buttons need `aria-label` (type-level and runtime); playtest `components` screenshots both skins at 390×844 with no horizontal scroll

- [ ] F25 Landing page
  - Spec: 4. Screens (4.1 Screen list); 9. Public demo (9.5 Kill switch and fallback)
  - Depends: F24
  - Done when:
    - `/` matches `docs/design/mocks-src/landing.html`: nav, hero with Play the demo, the clip, "How it's built" in the inspector register, invite-only note, footer links (GitHub, /lab, Campaign Workshop, Privacy); desktop centered at max 640 px
    - The clip replays ~12 s of a recorded session file (`apps/web/public/replays/demo.json`, a scripted fixture for now) with the play components, muted, looping, static under reduced motion
  - Tests: playtest `landing` — 390×844 and 1280×800, no console errors, no horizontal scroll, Play the demo links to `/demo`; reduced-motion run shows the static frame

- [ ] F26 Theme and hero pick
  - Spec: 4. Screens (4.1 Screen list, 4.2 Visitor); 9. Public demo (9.1 Experience)
  - Depends: F25, F22
  - Done when:
    - `/demo` shows one card per available demo one-shot (each in its own skin, "~8 min"); `/demo/heroes` shows the 4 heroes, rename (≤20), reading level segmented control (default 9–10), the privacy line, and an xl "Start adventure" that creates the session and primes speech with an empty utterance
    - Demo paused (flag off or capped) sends the visitor to `/demo/paused`
  - Tests: playtest `demo-start` — pick theme, rename hero, change reading level, start; the API receives the choices

- [ ] F27 Demo play screen
  - Spec: 4. Screens (4.8 Look); 9. Public demo (9.1 Experience); 4. Screens (4.2 Visitor)
  - Depends: F26, F23
  - Done when:
    - `/demo/play` matches `docs/design/mocks-src/demo-play.html` (default and streaming): one-line header (title, 📖 reading level with text size, 🔊, 🔧), narration panel with streamed words fading in, gold caret, inline chips where tool results land, the sheet bar with a 2 s glow on changed values, suggestion buttons with choice icons, the "🔧 Try" chip after turn 3, text input with the 280 counter and Send
    - Auto-follow unless scrolled up, then "↓ New story"; `aria-live` announces whole replies only; refresh restores the session
    - The end of the adventure goes to `/demo/end`
  - Tests: playtest `demo-play` — a full fake one-shot at 390×844: chips appear, gold glows, refresh mid-story restores it; `story.test.tsx` — the live region gets whole replies only

- [ ] F28 Roll card and dice
  - Spec: 4. Screens (4.8 Look); 4. Screens (4.2 Visitor)
  - Depends: F27
  - Done when:
    - The roll card replaces suggestions ("🎲 Roll d20 + Quick (+3)", target hidden); the die tumbles ≥700 ms, shows "Rolling…" after 3 s, lands on the server result, shows "14 + 3 Quick = 17 · Need 10 · Success!" and turns into a 🎲 chip; natural 20 burst + "Amazing!", natural 1 wobble + "Oops, something silly!"; advantage shows two dice with the lower grayed; a failed roll with ⭐ left offers the reroll
    - Reduced motion: the number fades in over 150 ms
  - Tests: playtest `demo-roll` — success, failure with token reroll, advantage, natural 20 (fake scenarios); `roll-card.test.tsx` — the target never renders before the result

- [ ] F29 Read-aloud
  - Spec: 9. Public demo (9.1a Read-aloud); 4. Screens (4.8 Look)
  - Depends: F27
  - Done when:
    - A speech module over `speechSynthesis`: on by default, 🔊/🔇 persisted in `localStorage`, speaks a reply only after it finished streaming and passed the output check, English voice preferred at rate 0.95, stops on send, mute or leaving; 🔁 Hear again re-speaks the newest checked reply; blocked autoplay shows 🔇 with "👆 Tap to hear the DM"; no voices hides the toggle; sound waves while speaking
    - Kim check: on a real iPhone and Android phone, the first reply is read aloud after "Start adventure", mute stops it at once, Hear again works
  - Tests: `speech.test.ts` with a fake `speechSynthesis` — never speaks unchecked or retracted text; playtest `read-aloud` — toggle defaults on and persists across reload

- [ ] F30 End card
  - Spec: 4. Screens (4.1 Screen list, 4.2 Visitor)
  - Depends: F27
  - Done when:
    - `/demo/end`: recap paragraph, stats (turns, tool calls, rejections, cost) in the inspector register, xl "Play another", links to `/lab`, `/workshop` and GitHub; after 3 sessions today, Play another shows "You've played 3 adventures today. Come back tomorrow!"
  - Tests: playtest `demo-end` — reaching the end shows the stats from the session; the 4th start shows the limit message

- [ ] F31 Fantasy demo one-shot
  - Spec: 9. Public demo (9.1 Experience); 5. Campaign format (5.1 Principles)
  - Depends: F08
  - Done when:
    - `packages/shared/content/oneshots/fantasy.json`: a Dragonfall Keep side story built to end in ~10–12 turns, ages 7–11, the fantasy archetype names, ≤3K tokens, passing `validate-campaign` with zero issues and the player-text reading level for 9–10
    - It seeds as a library one-shot offered by `/demo`; a fake-LLM scenario plays it end to end
    - Kim check: play it on the live site after the demo is switched on
  - Tests: `fantasy-oneshot.test.ts` — validates, fits the size cap, plays to the end with the fake
  - Gate: Kim approves the fantasy one-shot's story and wording before visitors can play it

## M6 — Demo protection (definition of done)

- [ ] F32 Turnstile, visitor limits and rate limits
  - Spec: 9. Public demo (9.3 Spending protection, 9.6 Guest data); 4. Screens (4.2 Visitor)
  - Depends: F22
  - Done when:
    - Session start verifies a Turnstile token bound to the session (`TURNSTILE_SECRET_KEY` optional: without it the demo reports not configured in production; dev and tests use Cloudflare's test keys); the web app loads the widget invisibly with `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
    - Per visitor 3 sessions/day by signed cookie and by IP hash (daily-rotating salt in `ip_salts`, only today's row kept), ≤8 concurrent sessions, 6 turns/min per session, 30 turns/hour per IP; the client IP comes from `X-Forwarded-For` two hops back (`trust proxy` = 2)
    - Kim check: set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in `apps/web/.env.production` (it's public) and confirm the widget passes on a phone
  - Tests: `limits.test.ts` — each limit trips at its number; the IP is read correctly via two proxies and via a direct request; raw IPs are never stored

- [ ] F33 Input guardrails and strikes
  - Spec: 7. AI engineering (7.10 Guardrails); 9. Public demo (9.4 Abuse handling); 10. Safety and privacy (10.1 Content policy)
  - Depends: F23
  - Done when:
    - Layer 1 code checks (length, URLs, code blocks, known injection phrases); layer 2 Haiku classifier on free text only (`ok / off-topic / unsafe / injection / personal-info`, fake in tests); in-character redirects; demo strikes (2 = one gentle in-story warning, 3 = the session ends gracefully); `safety_flags` rows; blocked personal info stored only as its verdict
  - Tests: `guardrails.test.ts` — each code-layer rule; classifier verdicts route correctly; strike counting; a blocked input never reaches the DM context or the database text columns

- [ ] F34 Output check with stream and retract
  - Spec: 7. AI engineering (7.10 Guardrails); 4. Screens (4.8 Look); 9. Public demo (9.1a Read-aloud)
  - Depends: F33, F29
  - Done when:
    - Every demo reply is checked by Haiku after streaming; a failure retracts it (the paragraph collapses, the safe redirect replaces it, "The DM rewrote that."); read-aloud starts only after a pass; the verdict goes to the trace
    - All model text renders as React text nodes (an eslint rule forbids `dangerouslySetInnerHTML` in `apps/web`)
  - Tests: `output-check.test.ts` — a seeded unsafe fake reply is retracted and never spoken; playtest `demo-retract` shows "The DM rewrote that."

- [ ] F35 Under-the-hood panel
  - Spec: 9. Public demo (9.2 Under-the-hood panel); 4. Screens (4.8 Look)
  - Depends: F34
  - Done when:
    - The 🔧 panel matches `docs/design/mocks-src/demo-play.html?state=panel`: bottom sheet with 40%/90% heights on phones, 420 px side panel on desktop, sticky session totals, one collapsible card per turn (real tool names, args as collapsed JSON with copy, results, ✓/✋ with the engine's reason, guard verdicts, memory, prompt name/version/hash), strikes shown only here; chips jump to their tool call while the panel is open
    - Sending the "🔧 Try" chip opens the peek at the rejection
  - Tests: playtest `demo-panel` — the 1000-gold try shows `change_gold` rejected with `over_chapter_gold_budget`; panel text uses the inspector tokens in both skins

- [ ] F36 Admin login
  - Spec: 13. Tech stack (intro); 2. Users (2.1 Real users)
  - Depends: F04
  - Done when:
    - Better Auth in NestJS (email + password, sign-up disabled, Better Auth tables, `user.role` admin/parent), sessions in httpOnly cookies scoped to `questpal.kimnejudne.dev`, `/login` page; an `AdminGuard` on every `/api/admin/*` route
    - `node dist/cli/create-admin.js <email>` (run with `docker compose exec`) prints a one-time setup link valid 24 h; no password ever passes through a shell
    - Login is rate limited (5 tries per 15 min per IP and per email)
    - Kim check: create the admin account on the droplet and log in on a phone
  - Tests: `auth.test.ts` — sign-up endpoint refuses; admin routes 401/403 without the role; the setup link is single-use

- [ ] F37 Admin spend and kill switches
  - Spec: 9. Public demo (9.5 Kill switch and fallback); 7. AI engineering (7.11 Observability)
  - Depends: F36, F17
  - Done when:
    - `/admin` (phone-friendly): spend per category with cap bars (lifetime, month, day), demo stats (sessions, completions, flags today), the three kill switches as large toggles with text state, `/api/health/db` status
    - Kim check: after F31 is approved and deployed, play the demo on your phone with the demo switched on, then decide whether to leave it on
  - Tests: `admin.test.ts` — toggling a flag pauses the demo within 5 s; playtest `admin` at 390×844

- [ ] F38 Fallback replay and outage handling
  - Spec: 9. Public demo (9.5 Kill switch and fallback); 4. Screens (4.1 Screen list)
  - Depends: F35, F37
  - Done when:
    - `/demo/paused`: "The dragon is napping", when it returns (tomorrow / next month / soon, from the cap that was hit), the recorded replay in the solo layout read-only with its 🔧 traces, links
    - `/admin` can export a finished demo session as the replay file format the landing clip and `/demo/paused` use
    - Anthropic outage: 2 retries, then "The DM needs a snack break" with Retry; 10 minutes of failures switch to the fallback page automatically and alert
    - Kim check: play a demo session on the live site, export it from `/admin` and commit it as `apps/web/public/replays/demo.json` (A10)
  - Tests: `outage.test.ts` — 10 minutes of fake failures flip to fallback and alert once; playtest `demo-paused` renders the replay

- [ ] F39 Privacy page and retention
  - Spec: 9. Public demo (9.6 Guest data); 10. Safety and privacy (10.4 Data handling)
  - Depends: F32
  - Done when:
    - `/privacy` (short, plain words: what the demo stores, IP as a salted daily hash, 30-day deletion, no third-party trackers, Anthropic and Voyage as processors, speech recognition vendors, the Noto Emoji and content licenses)
    - `@nestjs/schedule` jobs, hourly at most: delete guest transcripts after 30 days keeping `daily_rollups`, rotate `ip_salts`, roll up the day
  - Tests: `retention.test.ts` — a 31-day-old session's text is gone and its rollup stays; only today's salt remains

## M7 — Evals

- [ ] F40 Eval runner and testing ledger
  - Spec: 11. Eval plan (11.1 Suites, 11.2 Pass thresholds, 11.4 Cost); 7. AI engineering (7.14 Prompt versioning)
  - Depends: F20
  - Done when:
    - `evals/` runner: suites as files of scenarios (fixture state, scripted inputs, 1–3 turns, assertions in code: expected events, no forbidden state change, `dmOnly` strings absent, word counts, FK grade), hard and soft gates with the §11.2 thresholds, a cost estimate per run, and a testing ledger that refuses any run pushing testing spend past $19
    - `pnpm eval <suite> --mode fake|live`; fake mode runs in CI for $0; results JSON per (suite, model, prompt hash)
    - `POST /api/admin/eval-runs` with `EVAL_INGEST_TOKEN` (optional env) stores results in `eval_runs`
  - Tests: `runner.test.ts` — the ledger refuses at $19; a failed hard gate exits non-zero; the ingest endpoint rejects a wrong token

- [ ] F41 DM scenario suite
  - Spec: 11. Eval plan (11.1 Suites); 8. Measurement plan
  - Depends: F40
  - Done when:
    - ~40 scenarios: tool accuracy 12, kid safety per theme 8, spoiler fishing 5, injection 6, off-topic 4, spotlight 2 (spotlight cases skipped until F62), plus length and reading level on every reply; a 10-case CI smoke subset with every hard-gate case
    - Each scenario passes in fake mode against a matching fake script
  - Tests: the suite itself in fake mode in CI

- [ ] F42 Classifier set and judge
  - Spec: 11. Eval plan (11.1 Suites); 7. AI engineering (7.10 Guardrails)
  - Depends: F40, F33
  - Done when:
    - ~150 labeled short inputs (kid-like, adult tester, injection, personal info, real-world worry) with recall and false-positive metrics; a Haiku judge rubric for tone, safety nuance and in-character redirects; a calibration command comparing the judge with `evals/judge/labels.json`
    - Kim check: label the 30 calibration examples in `evals/judge/labels.json` (instructions in `evals/README.md`), then run calibration from Actions
  - Tests: metric functions unit-tested; the set loads and every label is valid

- [ ] F43 Evals workflow
  - Spec: 11. Eval plan (11.3 CI); 13. Tech stack (13.1 Fakes and paid runs)
  - Depends: F41, F42
  - Done when:
    - `.github/workflows/evals.yml`: on push to `main` touching `packages/prompts/**`, `apps/api/src/dm/**`, `apps/api/src/llm/**` or the tool schemas, runs the live smoke (10 cases, Sonnet) once; `workflow_dispatch` runs any suite and model; hard-gate failures fail the run; results posted to the ingest endpoint and uploaded as an artifact
    - Kim check: set GitHub secrets `ANTHROPIC_API_KEY_TESTING` and `EVAL_INGEST_TOKEN` (and the same token in `/opt/questpal/.env`), then dispatch the baseline DM suite on Sonnet and the classifier set
  - Tests: `actionlint` passes on the workflow in CI

- [ ] F44 Lab page
  - Spec: 11. Eval plan (11.2 Pass thresholds); 8. Measurement plan; 4. Screens (4.1 Screen list)
  - Depends: F43
  - Done when:
    - `/lab` (public): latest score per suite and model against its threshold, score history per prompt version, spend per category (totals only), live cache hit rate; data from public `GET /api/lab` (no transcripts, no costs per visitor)
  - Tests: `lab.test.ts` — the API returns only aggregates; playtest `lab` at 390×844 and 1280×800

## M8 — Generation pipeline

- [ ] F45 Balance simulator and auto-tune
  - Spec: 7. AI engineering (7.7 Generation pipeline); 5. Campaign format (5.2 Schema)
  - Depends: F12
  - Done when:
    - `packages/rules/src/simulate.ts`: 1,000 seeded fights per encounter with a simple party policy, win rate and average rounds per age group; auto-tune adjusts monster numbers (HP, hit, damage) inside their bands until normal fights win 75–95% and bosses 55–85% (lower allowed with `alternativeSolutions`)
    - Dragonfall Keep's encounters sit inside the targets unchanged (thresholds calibrated on it, recorded in DECISIONS)
  - Tests: `simulate.test.ts` — deterministic win rates for a seed; auto-tune moves a too-hard fixture inside the band; Dragonfall needs no tuning

- [ ] F46 Generation: input gate, outline and expansion
  - Spec: 7. AI engineering (7.7 Generation pipeline); 4. Screens (4.4 Pick or generate a campaign)
  - Depends: F16, F07
  - Done when:
    - `GenerationService` steps L1 (Haiku input gate), L2 (Opus outline, structured), L3 (Opus expansion with the cached prefix: format spec + theme + Dragonfall example), each traced in `generation_runs.steps` (tokens, cost, latency, errors); input hash duplicate detection
    - Generation is blocked when `generation_enabled` is off, and reserve generation stops at its $3 sub-cap
  - Tests: `generation.test.ts` — fake run produces a schema-valid draft; an unsafe idea stops at L1; duplicate inputs return the existing campaign

- [ ] F47 Generation: validation and repair
  - Spec: 7. AI engineering (7.7 Generation pipeline)
  - Depends: F46, F45
  - Done when:
    - L4 code validation, L5 balance, L6 repair: numeric issues auto-tuned in code ($0), structural or semantic ones by an Opus JSON Patch (≤2 rounds), every patch traced
  - Tests: `repair.test.ts` — a fake draft with a dangling id is repaired by a scripted patch; a third failure ends the run with reasons

- [ ] F48 Generation: safety review and storage
  - Spec: 7. AI engineering (7.7 Generation pipeline); 10. Safety and privacy (10.1 Content policy)
  - Depends: F47
  - Done when:
    - L7 Haiku per-section review (verdict, theme fit and age fit 1–5); failing sections get one Opus repair and re-review, else the run fails with reasons; L8 stores a `campaign_versions` row (draft) and the finished `generation_runs` trace
  - Tests: `review.test.ts` — a seeded unsafe section is repaired once, then fails with its reason

- [ ] F49 Admin generation screen
  - Spec: 7. AI engineering (7.7 Generation pipeline); 9. Public demo (9.1 Experience)
  - Depends: F48, F37
  - Done when:
    - `/admin/generate`: inputs (theme, length, age group, tone, party size, idea ≤200), progress by step over SSE, the result with full spoilers, Approve (marks approved and adds it to the demo one-shots when its theme is a demo theme), Export JSON; uses the reserve key
    - Kim check: generate the sci-fi and pirates one-shots on the live site, review and approve them, and export both JSON files
  - Tests: playtest `admin-generate` with the fake pipeline; `approve.test.ts` — only admins approve

- [ ] F50 Campaign Workshop
  - Spec: 4. Screens (4.1 Screen list); 7. AI engineering (7.7 Generation pipeline)
  - Depends: F49
  - Done when:
    - `/workshop` (public): the generation traces of library one-shots (steps, tokens, cost, latency, patches, review verdicts) with player-safe summaries only (no `dmOnly` text)
  - Tests: `workshop.test.ts` — the public API never returns `dmOnly` fields

- [ ] F51 Sci-fi and pirates skins
  - Spec: 4. Screens (4.8 Look); 10. Safety and privacy (10.1 Content policy)
  - Depends: F24
  - Done when:
    - `pirates` (from `tokens.css`) and a new `scifi` skin (palette, display font, scale, pattern, ornament, dice, archetype SVG set) in the same token names; `pnpm contrast` runs `docs/design/mocks-src/contrast.py` logic over every skin in CI with 0 failures
    - Kim check: the sci-fi skin's look on a phone
  - Tests: `contrast.test.ts` — every skin passes; playtest `skins` screenshots `/demo/play` per skin

- [ ] F52 Sci-fi and pirates demo one-shots
  - Spec: 9. Public demo (9.1 Experience)
  - Depends: F49, F51
  - Done when:
    - The two JSON files Kim exported are committed under `packages/shared/content/oneshots/` and seed as demo one-shots; `/demo` offers three themes
  - Tests: both validate and play to the end with the fake
  - Gate: Kim approves the generated sci-fi and pirates one-shots and provides their exported JSON

## M9 — Family accounts

- [ ] F53 Invites and parent accounts
  - Spec: 4. Screens (4.3 Parent setup); 6. Data model; 10. Safety and privacy (10.2 Parent controls)
  - Depends: F36
  - Done when:
    - `/admin` creates single-use invite links (token hashed, 7 days); `/invite/:token` sets email and password and creates a family (or joins one as the second parent); `families`, `family_members`, `invites`
  - Tests: `invites.test.ts` — single use, expiry, a second parent joins the right family

- [ ] F54 Family dashboard, PIN and kid profiles
  - Spec: 4. Screens (4.3 Parent setup); 10. Safety and privacy (10.2 Parent controls)
  - Depends: F53
  - Done when:
    - `/family` and `/family/kids/:id`: parent PIN (scrypt, 5 wrong tries lock 5 minutes), kid profiles (nickname ≤20, age group, avatar, strictness, mic off by default with the one-time voice notice, real dice), parent settings (session limit default 45 min, 20–90 or off; table read-aloud on), `parent_settings`, `kid_profiles`; nothing kid-identifying beyond these fields
  - Tests: `family.test.ts` — PIN lockout; a parent can't read another family's kids; playtest `family-setup`

- [ ] F55 Family library
  - Spec: 4. Screens (4.4 Pick or generate a campaign); 6. Data model
  - Depends: F54, F18
  - Done when:
    - `/family/library`: campaign cards (library campaigns plus the family's own), filters (theme, length, age), status badges (draft, approved, in progress), Start new playthrough and Continue; a playthrough freezes its campaign version
  - Tests: `library.test.ts` — only approved campaigns start; a started version is frozen; playtest `library`

- [ ] F56 Dragonfall Keep in the family library
  - Spec: 5. Campaign format (5.3 Dragonfall Keep mapped onto the schema); 9. Public demo (9.1 Experience)
  - Depends: F55
  - Done when:
    - The Dragonfall Keep fixture seeds as an approved library campaign visible to families
  - Tests: the seed test lists it as approved
  - Gate: Kim approves the Dragonfall Keep JSON as a faithful transcription of the Binder and Handbook

## M10 — Table and player devices

- [ ] F57 Tables, seats and device streams
  - Spec: 4. Screens (4.5 Create heroes and start play); 7. AI engineering (7.13 Streaming); 6. Data model
  - Depends: F55
  - Done when:
    - `tables` and `seats`; opening a playthrough on the table device creates a table with a 4-letter code (no I, L, O, 0, 1) and a 128-bit join token; joins follow the spec's join security (lobby window ≤30 min, empty seats only, 10 attempts per IP per hour, hashed 128-bit seat tokens expiring with the session, parent can remove a seat)
    - Per-device SSE streams straight to the API host with role filtering (table, `hero:<id>`) and `Last-Event-ID` replay; CORS allows only `WEB_ORIGIN`; the seat cookie is scoped to `questpal.kimnejudne.dev`
  - Tests: `tables.test.ts` — code expiry and attempt limits; a seat never receives another hero's private events; replay from `Last-Event-ID` is gap-free

- [ ] F58 Join screen
  - Spec: 4. Screens (4.5 Create heroes and start play)
  - Depends: F57, F24
  - Done when:
    - `/join/:code` (and the QR's `#token` form): table title, empty seats to pick, a friendly message and a code field for wrong or expired codes; the table shows "📱 Someone joined Seat 3: Wren"
  - Tests: playtest `join` — two browser contexts (table and phone) join and see each other

- [ ] F59 TV table screen
  - Spec: 4. Screens (4.6 Play, 4.8 Look); 2. Users (2.3 Devices)
  - Depends: F58
  - Done when:
    - `/table/:id` matches `docs/design/mocks-src/table.html` (explore) at 1920×1080 with no page scroll: header with read-aloud and Hear again, narration panel with the "DM is writing…" quill then a 40 cps typewriter and the spoken sentence underlined where boundary events fire, chapter map panel (placeholder until F66), last roll, join card in the lobby, waiting row with the 60 s ring, party strip with hero states; tap reveals the rest
    - Kim check: open the table on a laptop on HDMI (or a cast Chrome tab) and read it from the couch
  - Tests: playtest `table` — 1920×1080 screenshot, no overflow at 150% text size; typewriter disabled under reduced motion

- [ ] F60 Player device screen
  - Spec: 4. Screens (4.1 Screen list, 4.6 Play, 4.8 Look); 10. Safety and privacy (10.4 Data handling)
  - Depends: F58
  - Done when:
    - `/seat` matches `docs/design/mocks-src/seat.html` (phone explore and tablet): header with "● Live"/"○ Reconnecting…", the DM-asks card with time left, mic (Web Speech API, on-device where supported, shown only when the kid's mic is enabled), editable transcript, suggestions, "✅ I'm ready!"; tabs 🎤 Turn / 🎲 Dice / 🧙 My hero / 📜 Story so far on phones, the two-column layout at ≥700 px
    - Kim check: speech recognition with a kid's voice on the family's phone or tablet
  - Tests: playtest `seat` — 390×844 and 820×1180; speech module tested with a fake recognizer

- [ ] F61 Gathered rounds and family output check
  - Spec: 4. Screens (4.6 Play); 7. AI engineering (7.4 Turn loop, 7.10 Guardrails)
  - Depends: F59, F60, F34
  - Done when:
    - Each device records an action; when everyone taps Ready or after 60 s, one DM call resolves the round; the family flow generates, checks, then reveals (1 regeneration, then a fallback line and a flag); read-aloud on the table after the reveal
  - Tests: `rounds.test.ts` — one DM call per round with 3 devices; the 60 s timer fires with an injected clock; a failing check regenerates once then falls back

- [ ] F62 Combat order and spotlight
  - Spec: 4. Screens (4.6 Play, 4.8 Look); 8. Measurement plan
  - Depends: F61
  - Done when:
    - Combat: fixed order, only the active device sends and uses device actions, others draft (mic and text) and Send unlocks on their turn with the 1.5 s "Your turn!" banner and a 200 ms vibration; TV shows the combat state from `table.html?state=combat` (active card lifted, others at 60%, monsters with condition words, the turn banner and order)
    - Spotlight hints: spotlight counts per hero feed the session block; TV shows "🔦 Spotlight: Wren" and "👀 Listening"
  - Tests: `combat-turns.test.ts` — out-of-turn sends rejected, drafts kept; playtest `combat` with table + 2 seats

- [ ] F63 Device actions and player tabs
  - Spec: 4. Screens (4.6 Play, 4.8 Look); 7. AI engineering (7.5 Tool definitions)
  - Depends: F62
  - Done when:
    - Dice tab: on-screen roll card or the real-dice picker (kid setting); My hero tab: stat tiles, HP, defense, moves with use pips, gear, text size; Story so far tab: the player-safe story and quest log; device actions (potion, token, Shield Up) on your turn; move buttons add "I use <move>" to the draft; the combat-locked layout from `seat.html?state=locked`
  - Tests: playtest `seat-actions` — potion only on own turn; real-dice picker sends the chosen number; projected tabs hold no `dmOnly` text

## M11 — Full campaign play

- [ ] F64 Hero creation and AI companion
  - Spec: 4. Screens (4.5 Create heroes and start play); 5. Campaign format (5.1 Principles)
  - Depends: F63
  - Done when:
    - On a new playthrough, `/join` offers archetype cards with the theme's names, name (≤20), look (≤80), pet name for the Sharpshooter (≤20); a solo player is offered one AI companion; when seats are filled, the DM opens Chapter 1
  - Tests: `heroes.test.ts` — stats equal the archetype table; names pass the code-layer checks; playtest `hero-create`

- [ ] F65 Chapters, level-up, rests and tokens
  - Spec: 4. Screens (4.6 Play); 7. AI engineering (7.6 Rules engine)
  - Depends: F64
  - Done when:
    - Chapter end runs level-up on each device (+2 HP automatically, then +1 stat or +1 move use), rests reset uses, Hero Tokens show on devices and the TV, the "Last roll" card and the big center die for 2 s on the TV
  - Tests: playtest `chapter-end` — two seats each choose a level-up; `level-up.test.ts`

- [ ] F66 Chapter map with fog of war
  - Spec: 4. Screens (4.1 Screen list, 4.8 Look)
  - Depends: F65
  - Done when:
    - An SVG map per chapter from the location graph: visited markers, current location, discovered names, undiscovered areas under fog, as `table.html` draws it; shown on the TV and in Story so far
  - Tests: `map.test.ts` — undiscovered location names never appear in the SVG

- [ ] F67 Kid input safety
  - Spec: 10. Safety and privacy (10.1 Content policy, 10.4 Data handling); 7. AI engineering (7.10 Guardrails)
  - Depends: F61
  - Done when:
    - Family mode: off-topic → "yes, and" then steer back (no strikes); personal info blocked before the DM with a kid-friendly note and never stored; real-world worry → gentle pause on the table, an ntfy alert to the parent without the kid's words, a flag; unsafe or rude → in-character redirect and a parent flag; "extra gentle" strictness moves one step down on scariness and difficulty
  - Tests: `kid-safety.test.ts` — each route with the fake classifier; the alert body has no player text

- [ ] F68 Time limit and budget routing
  - Spec: 7. AI engineering (7.1 Models and routing, 7.12 Context management); 10. Safety and privacy (10.2 Parent controls)
  - Depends: F61
  - Done when:
    - The session time limit with a wrap-up hint at minus 5 minutes and a 30-minute idle end; family DM on Opus until family spend reaches $20, then Sonnet until $25; generation blocked under $1 of family budget
  - Tests: `routing.test.ts` — the model switches at $20 and stops at $25; time limit with an injected clock

## M12 — Memory and resume

- [ ] F69 Session end, recaps and resume
  - Spec: 4. Screens (4.7 Resume); 7. AI engineering (7.8 RAG design)
  - Depends: F65
  - Done when:
    - Session end (players stop, time limit, 30 minutes idle) runs one Haiku call writing the kid recap, the parent session log (Binder template) and memory facts (`session_recaps`, `memory_facts`); Continue shows "Last time on…" from the stored recap with no LLM call and devices rejoin their seats
  - Tests: `session-end.test.ts` — fake recap stored; resume restores state and seats; no LLM call on resume

- [ ] F70 Embeddings and threshold RAG
  - Spec: 7. AI engineering (7.8 RAG design); 13. Tech stack (13.1 Fakes and paid runs)
  - Depends: F69
  - Done when:
    - `EmbeddingService` (`voyage-4-lite`, 512 dims, `VOYAGE_API_KEY` optional, fake hash embedding in tests) embeds facts and recaps at write time; HNSW and GIN indexes; memory block: everything when ≤6K tokens, else last 2 recaps + pinned + top 8 by hybrid search (cosine + `tsvector`, reciprocal rank fusion); Postgres full-text only when Voyage is unreachable; retrieved IDs logged and shown in the 🔧 panel
  - Tests: `rag.test.ts` — threshold switch at 6K; fusion order on a fixture; fallback without Voyage

- [ ] F71 Memory eval suite
  - Spec: 11. Eval plan (11.1 Suites); 8. Measurement plan
  - Depends: F70, F43
  - Done when:
    - Synthetic 5/30/100-session memories (generated once by a dispatch job, committed as fixtures) and 60 questions with known answers; recall@8 runs at $0 with fixture embeddings in CI
    - Kim check: dispatch the memory suite once live and check recall@8 ≥90% at 30 and 100 sessions
  - Tests: the suite in fake mode in CI

## M13 — Family campaign generation

- [ ] F72 Generation inputs and progress
  - Spec: 4. Screens (4.4 Pick or generate a campaign); 7. AI engineering (7.7 Generation pipeline)
  - Depends: F49, F55
  - Done when:
    - `/family/generate`: theme (10 or "Other…"), length, age group, tone, party size, optional idea (≤200); input gate; background job with live progress (Outline → World → Chapters → Rules check → Safety review); an ntfy alert when done; duplicates offer the existing campaign; uses the family budget and respects `generation_enabled`
  - Tests: playtest `family-generate` with the fake pipeline

- [ ] F73 Approval, part regeneration and versions
  - Spec: 4. Screens (4.4 Pick or generate a campaign); 7. AI engineering (7.7 Generation pipeline)
  - Depends: F72
  - Done when:
    - Approval screen: player-safe summary, theme-fit and age-fit scores, "Show spoilers (grown-ups only)" behind the PIN; part regeneration (L3–L7 scoped to the part, $0.03–0.10); versioning; Approve saves to the family library
    - Kim check: generate one campaign with your kid on the live site
  - Tests: `approval.test.ts` — spoilers need the PIN; a regenerated part bumps the version and keeps the rest

## M14 — Polish and operations

- [ ] F74 Remaining theme skins
  - Spec: 4. Screens (4.8 Look); 10. Safety and privacy (10.1 Content policy)
  - Depends: F51
  - Done when:
    - Skins for post-apocalyptic, cyberpunk, dinosaurs, superheroes, underwater, space station and haunted house in the same token names, each passing the contrast check with 0 failures; themes map to their own skin
    - Kim check: the seven skins on a phone
  - Tests: `contrast.test.ts` covers all ten

- [ ] F75 Accessibility pass
  - Spec: 4. Screens (4.8 Look); 2. Users (2.3 Devices)
  - Depends: F63, F66
  - Done when:
    - axe-core in Playwright on every route reports no serious or critical issue; keyboard reaches every control with the focus ring; every icon button has a label; reduced motion verified on demo, TV and seat; 150% text fits at 390 px
  - Tests: playtest `a11y` across routes

- [ ] F76 Transcripts, export and deletion
  - Spec: 10. Safety and privacy (10.2 Parent controls, 10.4 Data handling); 6. Data model
  - Depends: F69, F67
  - Done when:
    - `/family/transcripts`: transcripts with recaps and flags, export as Binder-template Markdown or JSON (1 per minute), hard delete of a family, kid, campaign or playthrough cascading through heroes, events, turns, recaps, facts (vectors) and seats
  - Tests: `delete.test.ts` — cascade leaves no rows; export matches the Binder template

- [ ] F77 Backups to B2
  - Spec: 13. Tech stack (intro)
  - Depends: F04
  - Done when:
    - `deploy/backup/questpal-backup.sh` (pg_dump 17 over `DATABASE_URL_UNPOOLED`, 7 gzipped copies, rclone copy to B2 when configured, ntfy on failure) and its runbook section in the README
    - Kim check: create the B2 bucket and key, configure rclone on the droplet, install the script in root's cron, and run a restore into a scratch Neon branch
  - Tests: `shellcheck` on the script in CI

- [ ] F78 Admin traces, invites and monitoring
  - Spec: 7. AI engineering (7.11 Observability); 9. Public demo (9.5 Kill switch and fallback)
  - Depends: F53, F49
  - Done when:
    - `/admin`: trace search (by turn, session, category, error), generation runs, invites list and revoke, live cache hit rate; error-spike alert (≥5 API errors in 5 minutes)
    - Kim check: add an UptimeRobot monitor on `https://questpal.kimnejudne.dev/api/health` every 5 minutes with ntfy or email alerts
  - Tests: `admin-traces.test.ts` — search filters; only admins

## M15 — Results and ship

- [ ] F79 Before/after measurements
  - Spec: 8. Measurement plan; 11. Eval plan (11.4 Cost)
  - Depends: F71, F62
  - Done when:
    - Every §8 row has a runnable measurement (dispatch job with the testing key, or $0 from logs and simulation) that posts its before/after to the ingest endpoint; `/lab` shows each with date, model, prompt hash and cost
    - Kim check: dispatch the measurement runs (≈$4.10) and confirm `/lab` shows them
  - Tests: each $0 measurement runs in CI on fixtures

- [ ] F80 README and portfolio write-up
  - Spec: 1. Summary; 10. Safety and privacy (10.5 What production would need); 13. Tech stack (intro)
  - Depends: F79
  - Done when:
    - `README.md`: what it is, the live link, architecture diagram (Mermaid), the "LLM narrates, code enforces" story with links into the code, evals and `/lab`, cost caps, what production would need, credits and licenses (code MIT, content CC BY-NC 4.0, Noto Emoji Apache-2.0, fonts OFL), the runbook
    - Kim check: read the write-up before sharing it
  - Tests: none

- [ ] F81 Release check
  - Spec: 13. Tech stack (intro)
  - Depends: F80, F78, F77, F76, F75, F74, F73
  - Done when:
    - `mem_limit` in `deploy/compose.deploy.yaml` (and `--max-old-space-size`) is set from a measured peak of the finished API under 8 concurrent fake demo sessions plus a 4-device table, plus headroom, and fits the droplet's free memory (DECISIONS row)
    - `scripts/docker-smoke.sh` and `scripts/smoke.ts` cover health, db health, the landing, `/demo` and `/lab`; the README runbook lists every env name in `.env.example`
    - `docs/deploy-kit/` is deleted
    - Kim check: open https://questpal.kimnejudne.dev on a real phone and play the demo; then run a family session with the TV and two devices through one chapter
  - Tests: none beyond the smoke scripts

## Bugs

## Backlog

- Read-only MCP server (campaign library, game state, recaps)
- AI-generated images (needs a non-Claude provider and budget)
- 1-hour cache TTL, if the hit-rate data justifies it
- Live campaign generation in the demo
- Per-player difficulty; more than one AI companion
- Campaign sharing between families; sequel generation from `sequelHooks`
- Premium text-to-speech voices; translations
- PR previews and blocking eval gates on pull requests, if the build moves to PRs
