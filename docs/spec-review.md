# QuestPal — Spec Review

2026-12-05 · Review of `docs/spec.md` (approved 2026-12-04, design pass folded in 2026-12-05) through four lenses: product design, architecture, security and privacy, ops and deploy. No spec changes yet; each finding proposes the text the spec should say instead, and a default that applies if Kim doesn't choose.

> **Applied 2026-12-05.** Findings 1–17 and 19–23 applied to `docs/spec.md` as their defaults (§4.1, §4.2, §4.5, §4.6, §4.8, §6, §7.2, §7.5, §7.11, §7.13, §9.1, §9.3, §9.5, §10.1, §10.2, §11.3, §13, new §13.1, §14 milestone 0), plus the design paths (`design/` → `docs/design/`) and the decision range (D0–D31). Kim's answers: **Q1** the spec's domains (`questpal.kimnejudne.dev` on Vercel, `api.questpal.kimnejudne.dev` on the droplet), so finding 18 is applied as its default. **Q2** the paid CI smoke runs automatically on pushes to `main` that touch prompts, DM code or tool schemas (§11.3). **Q3** every account exists (Anthropic ×4, Neon, Voyage, Turnstile, ntfy); the droplet's `.env` already holds all but `ANTHROPIC_API_KEY_TESTING` (a GitHub secret) and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (public, committed). Kim's local `.env` with real keys was moved out of the repo to `~/.config/questpal/env` (600).

Ground rules:

- Items marked **[decided]** in the spec can be challenged. Findings that do so say **Reverses [decided]**. (This spec marks decisions with D-numbers from the local `.claude/spec-decisions.md`; a finding that changes one names it.)
- Severity: **Must** (blocks an unattended build or ships something broken or unsafe), **Should** (real cost if skipped), **Could** (polish).
- **Clear-cut** findings have one sensible answer and are applied as defaults. **Fork** findings are a genuine product or cost choice and go to Kim, one question at a time.

## Verdict

The spec is unusually complete: priorities, budgets with caps, a typed tool surface over a pure rules engine, a schema, an eval plan with thresholds, and hi-fi mocks with tokens and a contrast script. The "LLM narrates, code enforces" core is very buildable unattended, because the rules engine, projection, caps and validation are pure code with deterministic tests. The top three risks are: (1) **nothing that needs a real Claude call can run in a build session**, yet several milestones end on one (a one-shot playing end to end, generated one-shots, baseline scores, the recorded replay), so the spec must say what the fake LLM is and which runs are Kim's; (2) **the split hosting has gaps** that bite on day one: client IPs behind two proxies, long-lived SSE through a Vercel rewrite, health checks that would keep Neon awake, migrations with no deploy step, and env names nobody has fixed; (3) **join codes** let a stranger who guesses four letters sit at a kid's table. With the Musts applied, it can drive an unattended build.

## Locks

These are fixed before the roadmap, because changing them after launch touches every screen and test:

- **Audience and locale:** two real audiences. Kim's family (a parent and a 9-year-old, invite-only) and portfolio visitors (recruiters, hiring managers, developers, on phones, no sign-up); designed for families with kids 6–12 in 1–4 player groups. English only, **US spelling** (V6), no translations (Later). No units. Money shown in USD only in the 🔧 panel, `/lab` and `/admin`. Times are durations ("42 s left", "~8 min"); the only clock times are in `/admin` and transcripts, shown in the viewer's browser time zone, stored in UTC.
- **Look:** the hi-fi mocks in `docs/design/` (`DESIGN.md` is the build reference; `mocks-src/tokens.css` holds the values). **Dark only**, warm "Candle & Ink" storybook, one scheme per skin; fantasy and pirates skins designed, 8 more follow the same token names. Fonts: Atkinson Hyperlegible Next (body), Fraunces SemiBold (fantasy display), Pirata One (pirates display), JetBrains Mono (🔧 panel, inspector register). Icons from a bundled SVG emoji set.
- **Stack:** as named by the spec: pnpm workspaces; `apps/web` Next.js (App Router) + Tailwind v4 + Radix; `apps/api` NestJS; `packages/shared`, `packages/rules`, `packages/prompts`, `evals/`; TypeScript, Zod 4, Drizzle, Postgres 17 + pgvector, Better Auth, `@anthropic-ai/sdk`, Vitest, Playwright; Node 26.
- **Keyed services** (each behind one module with a fake, finding A1): Anthropic (4 workspace keys), Voyage embeddings, Cloudflare Turnstile, ntfy; Neon Postgres (the fake is an in-process PGlite database). B2 backups later (host-side rclone, never in the app).
- **Data:** Neon Postgres (free tier, pgvector) is the only store; the API container is stateless. Backups: Neon's restore window plus a nightly `pg_dump` from the droplet, 7 copies, later copied to B2. A restore drill is a Kim check.

## Findings

### Product designer

#### 1. Unmocked screens need a written layout and a look check

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §4.1, §4.8
- **What goes wrong:** a session builds `/demo/heroes` with nothing to follow and invents a light card grid; the visitor's first two screens after the landing look like a different app. Theme pick, hero pick, end card, paused page, `/join/:code` and every parent and admin screen have no mock (the design pass drew them as "stretch, not drawn").
- **Proposed spec text:**
  - Add to §4.8: "Screens without a mock (`/demo`, `/demo/heroes`, `/demo/end`, `/demo/paused`, `/join/:code`, parent, admin, `/lab`, `/workshop`, `/privacy`) follow the written layouts in `docs/design/DESIGN.md` and use only its components and tokens. Their look is a Kim check, not a blocker."
- **Default:** applied as written; `DESIGN.md` carries the layouts.

#### 2. Mock details that disagree with the spec

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §4.8, §7.5, §9.2
- **What goes wrong:** a session copies the 🔧 panel mock literally and logs `roll_check` and `grant_gold` with "over scene loot cap (max 10)", a memory "threshold 0.78" and "dm v12"; none of those exist in the tool list, the budget model or the RAG design, so the panel shows fiction instead of the real trace.
- **Proposed spec text:**
  - Add to §4.8: "Where a mock and the spec disagree, the spec wins. Known cases: the 🔧 panel shows the real tool names from §7.5 (`request_check`, `change_gold`, …), the real rejection reason from the rules engine (e.g. 'over the chapter gold budget'), the RAG mode ('all memory, 3.1K tokens' or 'top 8 of 41 facts') and the prompt file name, version and short hash."
  - Add to §4.8 event chips: "Moves used by a hero (Shield Up!, Animal Friend) show as a chip in the 🎒 item color with the move's icon ('🛡️ Bramble: Shield Up! used')."
  - Add to §4.6 device actions: "Move buttons on a device (the mock's '🐺 Shadow') add 'I use <move>' to the drafted action; the DM resolves them with `use_move`. Only `spend_token`, `drink_potion`, `arm_shield_up`, `choose_level_up` and `roll` bypass the DM."
- **Default:** applied as written.

#### 3. The text-size setting is in the decisions and the tokens, not the spec

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §4.8
- **What goes wrong:** every `--text-*` token multiplies by `--text-scale` (D19/I1: 100–150%), but no screen in the spec has the setting, so it is never built and a grandparent on the couch can't enlarge the TV text.
- **Proposed spec text:**
  - Add to §4.8: "**Text size:** 100%, 125% or 150% per device, stored in `localStorage`, set from the 📖 menu in the demo, the 🧙 My hero tab on `/seat`, and the table's settings. It sets `--text-scale`; layouts must not overflow at 150% on a 390 px phone."
- **Default:** applied as written.

#### 4. The landing's looping clip has no source

- **Severity:** Could · **Kind:** clear-cut
- **Where:** §4.1, §9.5
- **What goes wrong:** a session has no video to embed, so it ships a placeholder box or records a fake GIF; the "real play" caption is then untrue.
- **Proposed spec text:**
  - Add to §4.1 landing: "The clip is not a video: it replays ~12 s of a recorded demo session (narration, chips, buttons) with the same components as `/demo/play`, muted, looping, and a static first frame with reduced motion. It and `/demo/paused` play from the same recorded session file; until Kim records one (Kim check), both use a scripted fixture session."
- **Default:** applied as written.

#### 5. Emoji in DM choices can't come from a bundled icon set

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §4.8 icons, §7.5 `end_turn`
- **What goes wrong:** the mocks' suggestions start with an emoji ("🤫 Sneak past the guard"). If the model writes the emoji, any of 3,700 emoji can appear, the bundled set can't cover them, and the TV and phones render different glyphs, which is what V4 set out to stop.
- **Proposed spec text:**
  - §7.5 `end_turn`: "choices[≤3]: `{ text ≤40 characters, icon: ChoiceIcon }`, where `ChoiceIcon` is a closed enum (`sneak, talk, fight, look, run, help, magic, item, shop, rest, other`) mapped to bundled SVGs."
  - §7.2 DM core prompt: "Narration and choice text contain no emoji; the server strips any that slip through before the output check."
- **Default:** applied as written.

#### 6. Refresh, back and a second tab in the demo

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §4.2, §9.1
- **What goes wrong:** a visitor's phone reloads the tab after they switch to the clock app mid-turn; with no rule, the demo either starts over (burning one of their 3 daily sessions) or shows an empty story.
- **Proposed spec text:**
  - Add to §4.2: "The demo session lives on the server, keyed by the cookie. Opening `/demo/play` again (refresh, back, a second tab) restores the transcript, sheet and pending roll from the event log. A turn in flight finishes on the server and appears on reload; a second tab is read-only while a turn is in flight. After 3 sessions in a day, Play another explains 'You've played 3 adventures today. Come back tomorrow!' and links to `/lab` and `/workshop`."
- **Default:** applied as written.

### Architect / tech lead

#### 7. No build session can call Claude: name the fakes and the paid runs

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §7, §11, §13 Testing, §14
- **What goes wrong:** milestone 3 ends with "a one-shot plays end to end through the API", 6 with "baseline scores published", 7 with "generate the sci-fi and pirates one-shots", 14 with before/after runs. A build session has no API key (and must not), so each of these either blocks forever or gets faked silently and reported as done.
- **Proposed spec text:**
  - New §13.1 **Fakes and paid runs:** "Every keyed service sits behind one module with a fake chosen by env: `LlmService` (`LLM_MODE=fake|live`; the fake replays scripted tool calls and narration keyed by scenario and records `usage` with realistic token counts), `EmbeddingService` (`EMBEDDINGS_MODE=fake|live`; the fake is a deterministic 512-dim hash embedding), `TurnstileService` (Cloudflare's published test keys), `AlertService` (ntfy; the fake records alerts in memory). Development, tests, Playwright and CI use the fakes. Build sessions never hold a real key."
  - "Anything that spends API credit runs outside build sessions: eval suites, CI smoke, before/after measurements and the judge calibration run as `workflow_dispatch` jobs with the testing key (`evals.yml`), started by Kim or by the rule in Q2; generation of the sci-fi and pirates one-shots runs from `/admin` on the live API with the reserve key, by Kim. Milestone 'done when' lines that need a real model are met with the fake in the build and verified for real as Kim checks."
- **Default:** applied as written.

#### 8. Tests need Postgres with pgvector, and sessions have no database

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §6, §13 Testing
- **What goes wrong:** the first feature with a Drizzle query has nothing to run against: Neon is real (a key), and Docker may not be reachable inside the session sandbox or worth a service container on every CI job.
- **Proposed spec text:**
  - §13 Testing: "Tests, development and CI run Postgres in-process with PGlite (`@electric-sql/pglite` with its `vector` extension, through Drizzle's PGlite driver): a fresh migrated database per test file, no Docker, no network. Production uses Neon through `postgres` (postgres.js). The same Drizzle migrations run on both; anything PGlite can't run is flagged in `docs/DECISIONS.md` and covered by a Kim check against Neon."
- **Default:** applied as written.

#### 9. The web app holds no server-side data path

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §13 Frontend, Hosting
- **What goes wrong:** a session writes a Next.js server component that fetches `/family` data from the API on Vercel's side; the user's cookie isn't forwarded, the call crosses the internet a second time, and it needs an API URL and maybe a key in Vercel's env, which the split design says holds no secrets.
- **Proposed spec text:**
  - §13 Frontend: "`apps/web` renders static shells and client components; all data comes from the browser calling `/api/*` (rewritten to the API). No server actions, no route handlers, no server-side fetches to the API, no secrets in Vercel. Public config (`NEXT_PUBLIC_API_ORIGIN`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`) is committed."
- **Default:** applied as written.

#### 10. Long-lived SSE should not go through the Vercel rewrite

- **Severity:** Should · **Kind:** clear-cut · **Reverses [decided]** D27's "check in M0" for the family streams
- **Where:** §7.13, §13 Hosting
- **What goes wrong:** the table and every seat hold an SSE stream for a 45-minute session. A proxied rewrite is built for request/response; if it buffers or caps the stream's duration, every device reconnects every few minutes and the TV stutters during play, and the M0 check (a short stream) wouldn't show it.
- **Proposed spec text:**
  - §7.13: "Family table and seat streams connect straight to the API host (`EventSource` with `withCredentials`), with CORS allowing only the web origin and the seat cookie scoped to the web domain so the API subdomain receives it. The demo's per-turn stream (`POST /api/turns`, under 30 s) goes through the rewrite. All streams reconnect with `Last-Event-ID`, so a dropped stream loses nothing."
- **Default:** applied as written (it needs the API host to be a subdomain of the web domain: Q1).

#### 11. A deploy mid-turn leaves money reserved

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §7.4, §9.3 Enforcement
- **What goes wrong:** the API restarts during a demo turn after reserving its worst case; the reservation is never settled or released, so the daily cap shrinks by a ghost $0.03 each time, and with the autopilot deploying, a busy day shows "demo paused" early.
- **Proposed spec text:**
  - §9.3 Enforcement: "On start-up and every 5 minutes, reservations older than 5 minutes are settled at their reserved amount (we can't know if the call ran) and logged. A turn interrupted by a restart shows 'The DM needs a snack break' with Retry."
- **Default:** applied as written.

#### 12. Content written in build sessions needs Kim's approval before it ships

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §5.3, §9.1, §14 milestones 1, 4, 7
- **What goes wrong:** a session writes the fantasy one-shot (milestone 4) and converts Dragonfall Keep; the autopilot deploys them and visitors play text no adult has read (Sketchy's F73 nearly shipped unreviewed content the same way).
- **Proposed spec text:**
  - §9.1: "The fantasy one-shot is drafted in a build session and ships to visitors only after Kim approves it (a roadmap gate). The Dragonfall Keep JSON is a transcription of `docs/Dragonfall Keep - DM Binder.md` and `- Hero Handbook.md`; it is a test fixture from milestone 1 and enters the family library only after Kim's approval (a gate). The sci-fi and pirates one-shots are generated by Kim on the live site, approved there, exported as JSON and committed by a gated feature."
  - §9.5: "The kill switches `demo_enabled`, `family_enabled` and `generation_enabled` are **off** when the database is created. Kim turns the demo on in `/admin` after playing it on his phone."
- **Default:** applied as written.

### Security / privacy

#### 13. Env var names and what's required at start-up

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §13 Secrets
- **What goes wrong:** each session invents its own names (`ANTHROPIC_KEY_DEMO`, `DEMO_ANTHROPIC_API_KEY`), Kim pastes the wrong one into `.env`, and the first deploy that needs it aborts or crash-loops. If every key is required at start-up, the API can't deploy at F03 before Kim has every account.
- **Proposed spec text:**
  - §13 Secrets: "API env (droplet `/opt/questpal/.env`), parsed once at start-up; a malformed value throws `Invalid environment: <NAME> <problem>` without the value. Required: `DATABASE_URL` (Neon, pooled), `DATABASE_URL_UNPOOLED` (Neon, direct: migrations and `pg_dump`), `BETTER_AUTH_SECRET`, `COOKIE_SECRET`, `WEB_ORIGIN`. Optional (the feature reports 'not configured' and stays off): `ANTHROPIC_API_KEY_DEMO`, `ANTHROPIC_API_KEY_FAMILY`, `ANTHROPIC_API_KEY_RESERVE`, `VOYAGE_API_KEY`, `TURNSTILE_SECRET_KEY`, `NTFY_TOPIC`, `EVAL_INGEST_TOKEN`. GitHub secrets: `ANTHROPIC_API_KEY_TESTING`, `EVAL_INGEST_TOKEN` (evals only). Web (public, committed): `NEXT_PUBLIC_API_ORIGIN`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. No key ever reaches the web bundle, a log line or an error response."
  - §11.3: "Eval runs post their results to `POST /api/admin/eval-runs` with `EVAL_INGEST_TOKEN`; CI never holds the database URL."
- **Default:** applied as written.

#### 14. Client IPs behind Vercel and nginx

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §9.3 rate limits, §9.6
- **What goes wrong:** every demo request reaches NestJS from nginx, and nginx sees Vercel's egress address. With the default trust setting, all visitors share a handful of IPs: the "30 turns/hour per IP" and "3 sessions/day" limits trip for everyone after a few visitors, and the demo looks broken to the hiring manager who arrives at 3 pm.
- **Proposed spec text:**
  - §9.3: "The client IP is taken from `X-Forwarded-For` two hops back (`trust proxy` = 2: Vercel's rewrite, then nginx). Requests that reach the API host directly can claim any address, so per-IP limits are a convenience; Turnstile per session and the dollar caps are the backstop. A test covers both paths."
- **Default:** applied as written.

#### 15. A guessed join code seats a stranger at a kid's table

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §4.5, §6 `tables`/`seats`, §10.3
- **What goes wrong:** four letters are 457K codes. A bored teenager scripts `/join/AAAA…`; the family's lobby is open; they pick an empty seat, read the kid's story and type into it.
- **Proposed spec text:**
  - §4.5: "The QR encodes `/join/<code>#<128-bit token>` and joins directly. A typed 4-letter code (no I, L, O, 0, 1) works only while the lobby is open (until the DM opens Chapter 1, at most 30 minutes) and only for an empty seat, and the table shows '📱 Someone joined Seat 3: Wren' so the family sees every join. Join attempts are limited to 10 per IP per hour. Seat tokens are 128-bit, stored hashed, expire when the table session ends, and a parent can remove a seat from the table settings."
- **Default:** applied as written.

#### 16. What logs, alerts and the screen may contain

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §7.11, §9.6, §10.1, §10.4
- **What goes wrong:** a Pino debug line prints a kid's blocked input ("my address is …"), or the worry-pause ntfy alert includes the kid's words; ntfy.sh topics are public to anyone who knows the name. And a model reply rendered as Markdown lets `<img>` or a link into a kid's screen.
- **Proposed spec text:**
  - §7.11: "Logs and ntfy alerts never contain player text, narration, names, IP addresses, tokens or keys: ids, categories, verdicts and amounts only. A blocked personal-info input is stored only as its verdict."
  - §10.1: "All model text renders as plain text (React text nodes): no `dangerouslySetInnerHTML`, no Markdown renderer. The web app sends a CSP allowing only itself, the API origin and Turnstile."
  - §10.2: "The parent PIN is hashed (scrypt) and locks for 5 minutes after 5 wrong tries."
- **Default:** applied as written.

#### 17. Every inbound payload has a schema and a limit

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §6, §7.5, §10.2
- **What goes wrong:** a hero renamed to 5,000 characters lands in every cached prompt prefix and breaks the TV layout.
- **Proposed spec text:**
  - New in §6: "Every API body and query is parsed with a Zod schema from `packages/shared` at the controller (a global pipe); unknown keys are rejected. Limits: player action 280, hero name 20, kid nickname 20, hero look 80, pet name 20, generation idea 200, `remember` text 200, transcript export 1 per minute. Hero and kid names pass the input classifier's code layer (no URLs, no digits runs that look like phone numbers)."
- **Default:** applied as written.

### Ops / deploy

#### 18. Domains: keep the spec's or take the bootstrap's split defaults

- **Severity:** Must · **Kind:** fork
- **Where:** §1 Definition of done, §13 Hosting
- **What goes wrong:** the bootstrap's split target puts the client at `questpal.vercel.app` and the API at `api-questpal.kimnejudne.dev`. Those are different sites: cookies for direct SSE (finding 10) would have to be set on `kimnejudne.dev`, shared with every other app Kim hosts there, and Safari's tracking prevention can drop them. The spec's names (`questpal.kimnejudne.dev`, `api.questpal.kimnejudne.dev`) keep the API inside the web domain's cookie scope, at the cost of a Vercel custom domain and a DNS change (the `questpal` record becomes a CNAME to Vercel; `api.questpal` an A record to the droplet).
- **Proposed spec text:**
  - §13 Hosting: "Web: `https://questpal.kimnejudne.dev` (Vercel custom domain). API: `https://api.questpal.kimnejudne.dev` (droplet, nginx, Let's Encrypt). Cookies are host-only on the web domain, except the seat and parent session cookies, which are scoped to `questpal.kimnejudne.dev` so the API subdomain receives them."
- **Default:** the spec's domains as above.

#### 19. Deploy pipeline: the bootstrap's, not GHCR and Vercel's Git integration

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §13 CI/CD
- **What goes wrong:** with Vercel's Git integration, every autopilot push deploys the web app before CI has passed, and a preview deploy for every branch; with GHCR, the droplet pulls from a registry with credentials it doesn't need. The autopilot reads its own deploy workflow's job and step names to recover from failures and can't do that for either.
- **Proposed spec text:**
  - §13 CI/CD: "One workflow, `.github/workflows/deploy.yml`, on push to `main`: `checks` (lint, typecheck, tests, deterministic suite, Playwright), then `droplet` (build the API image on the runner, smoke-test it, `docker save | ssh docker load`, swap, health gate, automatic rollback to the previous image), then `vercel` (`vercel build` and `vercel deploy --prebuilt --prod` for `apps/web`, health check through the rewrite, rollback on failure). The Vercel project has no Git connection. No GHCR. PR previews are dropped (the autopilot pushes to `main`)."
- **Default:** applied as written.

#### 20. Migrations need a place to run, and must be additive

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §13 CI/CD ("Drizzle migrations run against Neon in the API deploy step")
- **What goes wrong:** the runner has no database URL (and shouldn't), so "in the deploy step" has nowhere to run; a session drops a column the running API still reads, and the old container 500s until the swap, or forever after an automatic rollback.
- **Proposed spec text:**
  - §13 CI/CD: "The API runs pending Drizzle migrations at start-up, before it listens, over `DATABASE_URL_UNPOOLED` with a Postgres advisory lock. Migrations are additive only (new tables, nullable or defaulted columns, new indexes); renames and drops happen in a later release once no deployed code reads the old shape. A rollback never rolls back the schema."
- **Default:** applied as written.

#### 21. Health checks would keep Neon awake all month

- **Severity:** Must · **Kind:** clear-cut
- **Where:** §13 Monitoring, §14 milestone 0
- **What goes wrong:** UptimeRobot hits `/api/health` every 5 minutes. If that does a DB round-trip, Neon never reaches its 5-minute auto-suspend, and the free tier's monthly compute hours run out mid-month: the whole app, family included, stops.
- **Proposed spec text:**
  - §13 Monitoring: "`GET /api/health` answers `{ok: true}` without touching the database (UptimeRobot, the deploy health gate, the container `HEALTHCHECK`). `GET /api/health/db` does one `select 1` and is called only by the deploy's smoke test and `/admin`. Scheduled jobs that touch the database run at most hourly."
  - §14 milestone 0 done-when: "`/api/health` is live through the rewrite, and `/api/health/db` reaches Neon."
- **Default:** applied as written.

#### 22. Backups need the direct connection string and a pg_dump 17

- **Severity:** Should · **Kind:** clear-cut
- **Where:** §13 Backups
- **What goes wrong:** the nightly `pg_dump` runs against Neon's pooled (PgBouncer) URL and fails, or the droplet's distro `pg_dump` is older than the server and refuses; nobody notices until a restore is needed.
- **Proposed spec text:**
  - §13 Backups: "Nightly at 03:30 UTC, host cron runs `pg_dump` 17 (`postgresql-client-17` from the PGDG apt repo) against `DATABASE_URL_UNPOOLED` from `/opt/questpal/.env`, keeps 7 gzipped copies in `/opt/questpal/backups/` (root-only), and sends an ntfy alert on failure. B2 copies come in milestone 13. A restore into a scratch Neon branch is a Kim check."
- **Default:** applied as written; set up in prep once `DATABASE_URL_UNPOOLED` is in `.env`.

#### 23. Container logs and memory

- **Severity:** Could · **Kind:** clear-cut
- **Where:** §7.11 ("Pino JSON logs with 7-day rotation"), §13 Hosting
- **What goes wrong:** Pino writes to a file inside the container, which dies on every deploy; or to stdout with Docker's default unbounded json-file log, which fills the droplet's disk over months.
- **Proposed spec text:**
  - §7.11: "Pino writes JSON to stdout. The compose file sets the json-file driver to `max-size: 10m`, `max-file: 7`."
  - §13 Hosting: "The API container's memory limit is measured in the Docker feature (peak during a scripted 8-session demo load) plus headroom, starting at 320 MB, with Node's `--max-old-space-size` set below it."
- **Default:** applied as written.

## Questions for Kim

1. **Domains** (finding 18): (a) the spec's `questpal.kimnejudne.dev` on Vercel + `api.questpal.kimnejudne.dev` on the droplet *(default, recommended)*; (b) the bootstrap's `questpal.vercel.app` + `api-questpal.kimnejudne.dev`.
2. **When the paid CI smoke runs** (§11.3, finding 7). The autopilot pushes straight to `main`, so there is no PR to block. (a) Automatically on pushes to `main` that touch `packages/prompts/**`, DM code or tool schemas, ~$0.25 each, inside the $19 ledger; failures show in the Actions tab and the morning report, and Kim fixes forward *(default, recommended)*; (b) only by hand (`workflow_dispatch`), $0 unless Kim runs it.
3. **Accounts and keys ready now** (project fact): which of Anthropic (4 workspace keys), Neon (`DATABASE_URL` and the unpooled URL), Voyage, Turnstile and ntfy exist today. Missing ones don't block the build (finding 13 makes them optional), but the matching feature stays off on the live site until the key is in `.env`.
