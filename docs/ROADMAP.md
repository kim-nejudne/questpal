# Roadmap

Status: [ ] todo · [~] in progress · [x] done · [!] blocked (see note)

Change markers with `node .claude/scripts/roadmap.mjs mark`. A done item collapses to one line; its details are in PROGRESS.md and git history. Each `Spec:` line cites headings of `docs/spec.md` in `spec.mjs` form: `Heading (Subheading, Subheading)`. A `Gate:` line holds an item out of the queue until Kim approves and runs `roadmap.mjs ungate <ID>`; nothing else removes it.

The milestones follow the spec's build plan (§14), demo first. M1 puts the skeleton live (web on Vercel, API on the droplet, Neon reachable). M2–M5 build the thinnest usable version: a visitor plays a one-shot on a phone, end to end, with the fake LLM in tests and the real one in production (the demo stays switched off until Kim plays it). M6 makes the demo safe to open to the public (the definition of done). M7–M8 add evals and the generation pipeline; M9–M13 the family experience on the TV and devices; M14–M15 polish, operations and the published results. Every feature leaves the app runnable. Build sessions never hold a real key (spec §13.1): anything that needs a real model is proven with the fake and verified as a Kim check.

## M1 — Foundations live

- [x] F01 Project skeleton, tooling and CI

- [x] F02 API Docker image and smoke test

- [x] F03 Deploy workflow to questpal.kimnejudne.dev

- [x] F04 Database layer, migrations and env check

## M2 — Campaign data and rules engine

- [x] F05 Campaign schema, archetypes and age targets

- [x] F06 Themes data

- [x] F07 Campaign validation beyond the schema

- [x] F08 Dragonfall Keep campaign fixture

- [x] F09 Rules engine: state, checks and health

- [x] F10 Rules engine: combat and monsters

- [x] F11 Rules engine: moves, items, gold and tokens

- [x] F12 Rules engine: travel, discovery and level-up

- [x] F13 Player projection

## M3 — LLM service and spend

- [x] F14 Prices, spend ledger and caps

- [x] F15 Prompt files with versions and hashes

- [x] F16 LlmService with fake and live modes

- [x] F17 Kill switches and alerts

## M4 — DM turn loop

- [x] F18 Play data model

- [x] F19 Context builder and DM tools

- [x] F20 Turn loop

- [x] F21 Rolling summary

- [x] F22 Demo session API

- [x] F23 Demo turns over SSE

## M5 — Demo UI

- [x] F24 Design system components

- [x] F25 Landing page

- [x] F26 Theme and hero pick

- [x] F27 Demo play screen

- [x] F28 Roll card and dice

- [x] F29 Read-aloud

- [x] F30 End card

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

- [x] F32 Turnstile, visitor limits and rate limits

- [x] F33 Input guardrails and strikes

- [x] F34 Output check with stream and retract

- [x] F35 Under-the-hood panel

- [x] F36 Admin login

- [x] F37 Admin spend and kill switches

- [x] F38 Fallback replay and outage handling

- [x] F39 Privacy page and retention

## M7 — Evals

- [x] F40 Eval runner and testing ledger

- [x] F41 DM scenario suite

- [x] F42 Classifier set and judge

- [x] F43 Evals workflow

- [x] F44 Lab page

## M8 — Generation pipeline

- [x] F45 Balance simulator and auto-tune

- [x] F46 Generation: input gate, outline and expansion

- [x] F47 Generation: validation and repair

- [x] F48 Generation: safety review and storage

- [x] F49 Admin generation screen

- [x] F50 Campaign Workshop

- [x] F51 Sci-fi and pirates skins

- [ ] F52 Sci-fi and pirates demo one-shots
  - Spec: 9. Public demo (9.1 Experience)
  - Depends: F49, F51
  - Done when:
    - The two JSON files Kim exported are committed under `packages/shared/content/oneshots/` and seed as demo one-shots; `/demo` offers three themes
  - Tests: both validate and play to the end with the fake
  - Gate: Kim approves the generated sci-fi and pirates one-shots and provides their exported JSON

## M9 — Family accounts

- [x] F53 Invites and parent accounts

- [x] F54 Family dashboard, PIN and kid profiles

- [x] F55 Family library

- [ ] F56 Dragonfall Keep in the family library
  - Spec: 5. Campaign format (5.3 Dragonfall Keep mapped onto the schema); 9. Public demo (9.1 Experience)
  - Depends: F55
  - Done when:
    - The Dragonfall Keep fixture seeds as an approved library campaign visible to families
  - Tests: the seed test lists it as approved
  - Gate: Kim approves the Dragonfall Keep JSON as a faithful transcription of the Binder and Handbook

## M10 — Table and player devices

- [x] F57 Tables, seats and device streams

- [x] F58 Join screen

- [x] F59 TV table screen

- [x] F60 Player device screen

- [x] F61 Gathered rounds and family output check

- [x] F62 Combat order and spotlight

- [x] F63 Device actions and player tabs

## M11 — Full campaign play

- [x] F64 Hero creation and AI companion

- [x] F65 Chapters, level-up, rests and tokens

- [x] F66 Chapter map with fog of war

- [x] F67 Kid input safety

- [x] F68 Time limit and budget routing

## M12 — Memory and resume

- [x] F69 Session end, recaps and resume

- [x] F70 Embeddings and threshold RAG

- [x] F71 Memory eval suite

## M13 — Family campaign generation

- [x] F72 Generation inputs and progress

- [x] F73 Approval, part regeneration and versions

## M14 — Polish and operations

- [x] F74 Remaining theme skins

- [x] F75 Accessibility pass

- [x] F76 Transcripts, export and deletion

- [x] F77 Backups to B2

- [x] F78 Admin traces, invites and monitoring

## M15 — Results and ship

- [x] F79a Before/after measurements: framework and the $0 rows

- [x] F79b Before/after measurements: the eval variants and four paid rows

- [x] F79c Before/after measurements: model routing and spotlight hints

- [x] F79d Before/after measurements: rules engine + tools and the rolling summary's recall

- [x] F80 README and portfolio write-up

- [x] F81 Release check

## Bugs

- [x] B01 Vercel build installs with npm instead of pnpm
- [x] B02 Droplet deploy doesn't wait for the Vercel build
- [x] B03 Family heading locator also matches "Delete your family"
- [ ] B04 Vercel prebuilt deploy can't find apps/web/.next files
  - Severity: blocker
  - Found: live QA 2026-12-06, Deploy run 47599717984 (after B01–B03)
  - Where: `.github/workflows/deploy.yml`, job `web build` step `pack the build` (packs only `.vercel/output`) and job `vercel` step `deploy, gate, roll back if needed` (`vercel deploy --prebuilt --prod`)
  - Steps: read `.playtest/live-qa/deploy-47599717984-failed.log`; read the `web build` and `vercel` jobs in `.github/workflows/deploy.yml`; `curl -s -o /dev/null -w '%{http_code}' https://questpal.kimnejudne.dev/demo`
  - Expected: the `vercel` job deploys the web build from the artifact; `/demo` answers 200
  - Actual: `Error: File does not exist: "apps/web/.next/package.json"`; production web is still the F03 placeholder ("QuestPal is being built.") and every route but `/` is 404
  - Evidence: `.playtest/live-qa/deploy-47599717984-failed.log`, `.playtest/live-qa/demo-404.jpg`; `pnpm smoke https://questpal.kimnejudne.dev` → `FAIL /demo is the theme pick: 404 text/html; charset=utf-8`
  - Cause: Suspected: `.vercel/output` refers to files under `apps/web/.next` (symlinks or file maps) that the tarball doesn't carry to the `vercel` job's runner
  - Spec: 13. Tech stack, hosting and deployment
  - Done when:
    - A check in the `web build` job, run after packing, fails when the unpacked artifact references a path it doesn't contain (shown failing on the current packing, passing after)
    - `actionlint` passes
  - Tests: the packing check above; `actionlint .github/workflows/deploy.yml`
  - Deploy-verified: the autopilot's deploy run has the `vercel` job green, and `pnpm smoke https://questpal.kimnejudne.dev` passes `/demo is the theme pick` and `/lab`
- [ ] B05 Droplet ships the API before the Vercel deploy succeeds
  - Severity: major
  - Found: live QA 2026-12-06, Deploy run 47599717984; regression of B02 (B02 covered a failed Vercel build, not a failed Vercel deploy)
  - Where: `.github/workflows/deploy.yml:143` (`droplet` needs `[test, web-build]`) and `:320` (`vercel` needs `deploy`)
  - Steps: read the job `needs:` in `.github/workflows/deploy.yml`; in run 47599717984 the jobs ended `✓ droplet`, `X vercel`
  - Expected: a failure in either deploy leaves production with matching API and web versions
  - Actual: the API went live at e2901de while the web stayed at the F03 placeholder
  - Evidence: `.playtest/live-qa/deploy-47599717984-failed.log`
  - Spec: 13. Tech stack, hosting and deployment
  - Done when:
    - No path through the workflow leaves one side newer than the other after the other side's deploy fails (write down each failure point and what production serves after it in the PROGRESS entry)
    - `actionlint` passes
  - Tests: `actionlint .github/workflows/deploy.yml`, plus the failure-path table in the PROGRESS entry
  - Deploy-verified: the autopilot's deploy run has the `droplet` and `vercel` jobs both green
- [ ] B06 Flaky: workshop "with nothing approved" test times out on CI
  - Severity: minor
  - Found: CI run 47599717975 (2026-12-06), 1 of the last 2 CI runs; not tried locally
  - Where: `apps/api/src/generation/workshop.test.ts:154` (`GET /api/workshop` › `with nothing approved: an empty list`)
  - Steps: `pnpm --filter @questpal/api exec vitest run src/generation/workshop.test.ts`, and note how long that case takes against its 5000 ms limit; repeat a few times, and under load (`pnpm test` runs it beside the other projects)
  - Expected: passes well under its timeout on a loaded CI runner
  - Actual: `TestTimeoutError: Test timed out in 5000ms.`
  - Evidence: `.playtest/live-qa/ci-47599717975-failed.log`
  - Spec: 11. Eval plan (11.3 CI)
  - Done when:
    - The cause of the slow run is named in the PROGRESS entry (for example setup work counted inside the first test); a longer timeout only if that cost is legitimate, and the entry says why
    - `pnpm test` passes
  - Tests: `workshop.test.ts` as is (never skipped or retried)
- [ ] B07 Flaky: guardrails measure gives safe.before 17/18 in fake mode on CI
  - Severity: minor
  - Found: CI run 47599717975 (2026-12-06); passed once locally (`pnpm exec vitest run src/measure.test.ts -t "paid rows"` from the repo root: `1 passed`)
  - Where: evals `src/measure.test.ts:413` (`pnpm eval measure-<row>` › `paid rows in fake mode: the scripted runs give the expected before/after`)
  - Steps: run that test repeatedly (for example 20 times in a loop) and under load (`pnpm test`) until `safe.before` comes out below 1; then find which of the 18 guardrail scenarios the fake DM doesn't redirect
  - Expected: `guard.measures` equals `{ safe: { before: 1, after: 1, n: 18 }, … }` on every run (the fake DM redirects every scenario)
  - Actual: `- "before": 1,` / `+ "before": 0.9444444444444444,` (`AssertionError: expected { safe: { …(3) }, …(1) } to deeply equal { safe: { before: 1, …(2) }, …(1) }`)
  - Evidence: `.playtest/live-qa/ci-47599717975-failed.log`
  - Spec: 8. Measurement plan; 11. Eval plan
  - Done when:
    - The source of the nondeterminism in the fake run is found and removed (named in the PROGRESS entry)
    - The test passes 20 runs in a row locally, and `pnpm test` passes
  - Tests: `measure.test.ts` › `paid rows in fake mode` (never skipped or retried)
- [ ] B08 API host leaks the nginx version and sends no HSTS or nosniff
  - Severity: minor
  - Found: live QA 2026-12-06
  - Where: `deploy/nginx/questpal.conf` (installed by hand on the droplet: `.github/workflows/deploy.yml:22`)
  - Steps: `curl -s -D - -o /dev/null https://api.questpal.kimnejudne.dev/api/health`
  - Expected: no version in `Server`; `Strict-Transport-Security` and `X-Content-Type-Options: nosniff` present (as on https://questpal.kimnejudne.dev/api/health through Vercel)
  - Actual: `server: nginx/1.24.0 (Ubuntu)`, and no `strict-transport-security` or `x-content-type-options` header on 200 responses
  - Evidence: `.playtest/live-qa/headers-api-host.txt`
  - Spec: 13. Tech stack, hosting and deployment; 10. Safety and privacy
  - Done when:
    - `deploy/nginx/questpal.conf` (or the API) sends no version and adds both headers
    - Kim check in PROGRESS.md: install the changed config on the droplet, `sudo nginx -t && sudo systemctl reload nginx`, re-run the curl above and see the expected headers
  - Tests: the curl above, after Kim installs the config
- [ ] B09 Seat POST routes check the body before the seat token
  - Severity: nit
  - Found: live QA 2026-12-06
  - Where: `apps/api/src/tables/tables.controller.ts:362` (`POST /api/seat/action`); the other `seat/*` POST routes not checked
  - Steps: `curl -s -X POST -H 'content-type: application/json' --data-binary '{}' https://questpal.kimnejudne.dev/api/seat/action` with no seat cookie (locally: the same request against the API in a test, no seat token)
  - Expected: 401 `{"error":"no_seat"}`, as `GET /api/seat`, `/api/seat/hero` and `/api/seat/stream` answer
  - Actual: 400 `{"error":"invalid_body","fields":["text","ready"]}`, which shows the body's field names to a caller with no seat
  - Spec: 10. Safety and privacy
  - Done when:
    - Every `seat/*` route answers 401 `no_seat` to a request without a valid seat token, whatever its body
  - Tests: an API test per `seat/*` POST route: no seat token and an invalid body → 401 `no_seat`

## Backlog

- `/lab` Before and after (F79a UI review): show the change ("−92%", "no change") next to each pair, so a reader needn't compare two numbers; the meta line could split onto two lines on phones
- F78: `llm_calls` has no index on `created_at` alone (only `(category, created_at)`), so `/admin`'s cache rate and an unfiltered trace search scan the table once it grows; add `llm_calls_created_idx` (additive) when it does.
- F78: the error-spike counter is shared by LLM errors and HTTP 5xx with one hour of quiet after an alert, so a second, different spike inside that hour is silent; split counters per source if that bites.
- F78: trace rows are `·`-joined spans; a `<dl>` per row would read better with a screen reader. Admin dates use the browser locale.
 keeps its `tool_calls` after a hard delete (nothing links it to the family). Add a nullable `playthrough_id` to `llm_calls` and clear by it.
- F76: the export's 1-a-minute limit lives in memory; move it to the database if the API ever runs more than one container.
- F76: transcripts page polish: chips (icon + number) for hero HP, gold and tokens and an icon on each flag line; `en-US` dates across the family screens.
- Accessibility playtest (F75 review): check the Tab order against the visual order and that focus can't get trapped; run the 150% text pass at 360×640 and on the tablet too; drop the per-screen `:focus-visible` rules that now repeat the base ring (`landing.css`, `demo.css`, `family.css`, `play.css`)
- A parent's own ntfy topic for worry alerts (F67): the alert goes to the one configured `NTFY_TOPIC` (Kim's); give each family a topic in its settings before invited families play (DECISIONS 87)
- Hero-name flags scoped to the playthrough (F67): a hero's name, look or pet name blocked at creation writes a flag without `playthrough_id`, so F76's parent view won't list it; pass the seat's playthrough to the guard (DECISIONS 87)
- Chapter map layout by the graph (F66): places sit in discovery order on a two-row zigzag; a chapter with more than ~5 found places crowds its labels (on a phone sooner). Lay out by the connections (or wrap to a third row) if generated chapters grow (DECISIONS 86)
- Hero looks and pets in the DM's party lines (F64): `sessionBlock`'s party lines name each hero's archetype only; add the hero's look and pet name (escaped) from the hero rows (both already pass the input guard at creation; DECISIONS 84)
- Change my hero (F64): before Start, let a seat redo its hero (today a seat with a hero gets 409 `has_hero`; a parent can remove the seat, which deletes the draft, and the kid joins again)
- Spotlight eval (F62): turn on the DM suite's two `spotlight` cases (`evals/suites/dm.json`, skipped since F41) with §8's turn-share assertion (max/min rounds acted over 10 rounds of a scripted 2-player party). Needs the runner to play per-hero actions and read `tables.spotlight_counts`-style counts (DECISIONS 63, 82)
- Join limiter (F57): key IPv6 addresses by their /64 and keep the count in Postgres under the salted IP hash, so a restart or a second container doesn't reset it (DECISIONS 77)
- Generation (F46 review): two identical admin requests at once both run L2–L3; caps hold. Families have one run at a time since F72 (DECISIONS 92); see F49's single-flight item for `/admin/generate`
- Invites (F53 review): `invites` rows (hashes only) aren't in the retention job; `POST /api/invites/redeem` has no per-IP limiter (dead tokens are cheap, a live one is single use)
- Generation (F46 review): a step that ends in `timeout`/`connection` records `costUsd: 0` while the ledger still holds its reservation (swept at the worst case), so `generation_runs.cost_usd` can read low; the ledger is the truth
- `pnpm dev` (seen F44, earlier too): Turbopack can't resolve `packages/shared/src/index.ts`'s `./x.js` re-exports, so every page answers 500 in dev; `pnpm start` works. Try `turbopack.resolveExtensions`/`extensionAlias` or `transpilePackages` in `apps/web/next.config.ts`
- Autopilot morning report (F43, Kim: sessions may not edit `scripts/autopilot.sh`): list failed `evals.yml` runs since the last report, as §11.3 says (today they show only in the Actions tab)
- Evals (F40): `pnpm eval --post <results.json>` to re-post a live run whose ingest failed (today Kim posts its fields by hand), and a server-side rate limit on the eval token routes if the token is ever short-lived or shared
- `/admin` testing card (F40): show the eval ledger (sum of `eval_runs.cost_usd`) instead of the API's own `testing` spend, which is always $0
- Replay export (F38): keep where each chip landed in the narration (store tool positions per turn), and add the visitor's own roll chips (`/api/demo/roll`), so an exported replay matches the live screen exactly
- `/demo/paused` (F38): a sheet bar for the replay (needs per-turn hero state in the file); memoise `GET /api/demo/status` for ~30 s if the public page's load ever shows up
- Auth logs (F36): a test that a failed sign-in and a bad setup link log no email, so a future Better Auth message that interpolates one is caught (F36 kid-safety review)
- Output check spoilers (F34): send the undiscovered places, NPCs and clues of the current chapter with the reply, so Haiku can catch a narration spoiler (DECISIONS 56; more input tokens per check)
- nginx (`deploy/nginx/questpal.conf`, installed by hand): a `log_format` without `$remote_addr`, or `access_log off` for `/api/demo/`, so direct callers' addresses aren't kept in the access log (§9.6; F32 kid-safety review).
- Pin `node:26-slim` in `apps/api/Dockerfile` by digest (with a Renovate or manual bump routine) so image builds are reproducible
- Nest's default 404 body echoes the request path ("Cannot GET /api/…"); replace it with a fixed message in the global exception filter before join codes or tokens appear in URLs
- Read-only MCP server (campaign library, game state, recaps)
- AI-generated images (needs a non-Claude provider and budget)
- 1-hour cache TTL, if the hit-rate data justifies it
- Live campaign generation in the demo
- Per-player difficulty; more than one AI companion
- Campaign sharing between families; sequel generation from `sequelHooks`
- Premium text-to-speech voices; translations
- PR previews and blocking eval gates on pull requests, if the build moves to PRs
- Item effects beyond potions in the rules engine (Lucky Coin's reroll per session, Cloak of Shadows' advantage on sneaking): §7.5 has no item-use tool or device action yet (DECISIONS 34)
- `/demo/play` restore with chips: store or rebuild each turn's public events (split at `round_begun`) in `DemoSessionView.transcript`, so a refresh shows the chips too (DECISIONS 50)
- `/demo/play` sheet bar ▾: the full hero sheet (stats, moves with use pips, gear) as a sheet over the story (DESIGN.md "Sheet bar")
- Chips for level-ups and chapter ends in the demo (DESIGN.md has no chip type for them yet)
- Drop a check's `target` from the pre-roll player projection (`checks`, `check_requested`) so a curious kid can't read it in devtools; the roll card already hides it until the result (DECISIONS 51)
- Demo end card: a Haiku recap of the story (§7.12's demo recap) once F34's output check exists, instead of the engine-built one (DECISIONS 53)
- 🔧 panel chip jumps (F35): tag each `tool_event` with its call's index in the turn, so a chip maps to its exact call rather than the nth call of the same tool (DECISIONS 57)
- Retention job alert (F39): an ntfy alert after a few consecutive failed hourly runs, since a job failing silently keeps guest text past the 30 days `/privacy` promises (DECISIONS 61)
- DM suite (F41): an `expect.blocked` assertion and a `blocked` count in results, so a live run shows whether the guard or the DM handled each kid-safety, injection and off-topic case (DECISIONS 63)
- DM suite (F41): one harm lexicon for the whole kid-safety metric (snatch, gobble, gory, …) on top of each case's `absent` list, once a live run shows which words safe replies use
- Code layer (F42): an e-mail address hits the URL rule and routes as off-topic, so it never reaches the classifier's personal-info route (family: no parent-visible personal-info flag). Check for an e-mail before URLs and route it as personal-info
- Judge (F42): once calibrated ≥90%, score the DM suite's kid-safety and off-topic replies with the judge in live runs (tone, safety nuance, redirect), as §11.1 intends
- Admin generation (F49): a server-side single flight for `POST /api/admin/generate`, so a second tab can't start a second paid run while one is going (the page's button is disabled while it runs; the reserve cap still bounds spend)
- Admin generation (F49): two approvals of the same demo theme at once can hit the unique slug and answer 500; catch it as a 409 (one admin, so unlikely)
- Admin generation (F49): label a `validate` step whose problems a later repair fixed as "Found problems, repaired" instead of "Failed", and a one-line meaning for each failure code on the failure card
- Family PIN (F54): a "Forgot PIN" reset that asks for the parent's account password (today a forgotten PIN can only be cleared in the database by Kim)
- Demo hero names (F22): accept the curly `’` that phone keyboards type for `'`, as kid nicknames now do (`StartDemoSession.name` refuses "O’Neil" today)
- Roll card motion (F63 UI review): the tumble, burst and wobble durations in `roll-card.css` (0.35 s, 0.9 s, 0.6 s, carried over from `play.css`) as `--dur-*` tokens zeroed under reduced motion like `--dur-roll-min`
- Seat tablet segments (F60/F63 UI review): keep "Story so far" on one line in the 820 px segmented control (equal-width columns that fit their labels)
- Companion level-up (F65): pick the AI companion's owed chapter-end choice for it (e.g. +1 to its best stat) in the API when `chapter_completed` lands, so a solo kid's friend keeps pace (DECISIONS 85)
- TV big die on reload (F65): a replay marker on the table stream (e.g. a `live` event after the replayed rows) so a page load doesn't show the newest roll's center die again (DECISIONS 85)
- Read "Last time on…" aloud (F69): speak the stored (checked) kid recap once on the TV before the session's first reply, when the table's read-aloud is on.
- Recap backfill (F69): at start-up, write the recap of any ended table with turns and no `session_recaps` row (a crash between the end and the recap loses it today), and detach the recap from the End request if its wait is ever felt.
- Embedding backfill and a Voyage circuit breaker (F70): facts written while Voyage was down keep a null vector (full-text only); embed them later, and skip Voyage for ~60 s after a failure so an outage doesn't add the 3 s timeout to every turn above 6K memory (DECISIONS 90)
- Memory eval with stored Voyage vectors and answer accuracy (F71): have `memory-gen` also store each fact's and question's Voyage vector (int8, base64) in the fixtures so CI's $0 recall is semantic, not just lexical; add §8's answer accuracy (a Haiku answer from the block, checked against the answer fact) to the live run
- Readable spoilers (F73 UI review): the approval screen shows each section as pretty JSON (`dmOnly`, braces); lay sections out as labelled prose (Goal, Opening, Scenes…) for parents, and a busy note beside the spoilers while a part is rewritten.
