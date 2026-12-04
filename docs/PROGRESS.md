# Progress

Handoff log, one entry per feature or bug. Newest first. Template:

```markdown
## F07 — Title (YYYY-MM-DD)
**What changed:** 2–4 bullets
**Decisions:** anything chosen where the spec was silent (also in DECISIONS.md)
**New dependencies:** each with a one-line reason, or none
**Notes for next session:** gotchas, half-finished edges, things to watch
**How to try it:** exact commands / URLs / which devices
```

## Kim checks

Things only Kim can do: real devices, real accounts and keys, live third-party services, and reviewing content. Unattended sessions add a line here instead of blocking. Format: `- [ ] Fnn: exact steps · what to look for`. Kim ticks them off.

- [ ] bootstrap: rotate the Neon role password (Neon console, Roles, reset), then update `DATABASE_URL` and `DATABASE_URL_UNPOOLED` in `/opt/questpal/.env` and `~/.config/questpal/env`, run `ssh root@165.245.189.5 /usr/local/sbin/questpal-backup` · exit 0, a new file in `/opt/questpal/backups`
- [ ] bootstrap: restore drill once the app has data: `zcat /opt/questpal/backups/questpal-<date>.sql.gz | psql <a scratch Neon branch URL>` · tables and row counts match production
- [ ] F02: on a machine with Docker, run `pnpm smoke:docker` from the repo root · ends with `PASS`, after `ok   /api/health answers {ok: true}`, `ok   runs as uid 1000`, `ok   HEALTHCHECK is starting` (or `healthy`) and `ok   stops on SIGTERM in 0s` (anything under 5 s). The deploy workflow's `build and smoke-test the image` step runs the same script on its first run
- [ ] F03: in the Vercel dashboard, open `kim-nejudne-projects/questpal` → Settings · Root Directory is `apps/web`, Framework Preset is Next.js, Node.js version is 26.x (or the newest Vercel offers; if 26 is missing, `vercel build` fails and `engines.node` needs a decision), Git is not connected, and the domain `questpal.kimnejudne.dev` is assigned
- [ ] F03: in GitHub, open Settings → Environments · a `production` environment exists and holds (or the repo holds) `SSH_HOST`, `SSH_USER`, `SSH_KEY`, `SSH_KNOWN_HOSTS`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`
- [ ] F03: after the autopilot's first deploy, open Actions → Deploy QuestPal · `checks`, `droplet` (including `build and smoke-test the image` and `healthy after N attempt(s)`) and `vercel` (including `smoke`) are green; `curl -sI https://questpal.kimnejudne.dev` shows the `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and `Referrer-Policy` headers, and https://questpal.kimnejudne.dev/api/health answers `{"ok":true}`
- [ ] F03: rollback drill once two deploys exist: Actions → Deploy QuestPal → Run workflow with `tag` = the previous short sha · the `droplet` job logs `IMAGE_TAG: <new> -> <old>` and `healthy`; then run it again with the newest sha to go forward

<!-- entries below, newest first -->

## F03 — Deploy workflow to questpal.kimnejudne.dev (2026-12-05)
**What changed:**
- `.github/workflows/deploy.yml` from the kit, keeping every job name (`checks`, `droplet`, `vercel`), step name and the `ABORT:` / `never became healthy` lines the autopilot matches. The changes are pnpm (`pnpm/action-setup@v6`, `cache: pnpm`, `pnpm install --frozen-lockfile` in every job) and the action versions `ci.yml` uses (checkout and setup-node v7)
- `apps/web/vercel.json`: the Next.js preset, `/api/:path*` → `https://api.questpal.kimnejudne.dev/api/:path*`, and the CSP (self, the API origin, `challenges.cloudflare.com`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. `next start` serves the same headers locally, so CI's playtest catches a CSP that breaks the page
- `apps/web/next.config.ts` commits the public config (`NEXT_PUBLIC_API_ORIGIN`, placeholder `NEXT_PUBLIC_TURNSTILE_SITE_KEY`). `.env.example` lists every spec §13 API name
- `README.md` with the runbook: deploy, rollback (dispatch with `tag`; `vercel rollback`), port, env names and break-glass steps
**Decisions:** DECISIONS 20–22 (public config in `next.config.ts`, not `.env.production`; the five spec-required names stay `# optional` until a feature reads them; CSP with `'unsafe-inline'` and headers under `next start`)
**New dependencies:** none (the workflow installs `vercel@54.0.0` globally on the runner, as the kit does)
**Notes for next session:**
- The workflow has never run: unattended sessions cannot push. The autopilot pushes and deploys right after this commit. Its first run is also the first real Docker build (F02's Kim check)
- When a feature first reads `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `BETTER_AUTH_SECRET`, `COOKIE_SECRET` or `WEB_ORIGIN`, it removes that name's `# optional` in `.env.example` and adds a fake to `EXTRA_ENV` in `scripts/docker-smoke.sh`
- The Turnstile feature replaces the placeholder site key in `apps/web/next.config.ts` and may tighten the CSP
- A new third-party origin (script, frame or fetch) needs adding to the CSP in `apps/web/vercel.json`, or the playtest fails with a console error
- Not checked: whether Vercel offers Node 26 (root `engines.node: 26.x`). A Kim check covers it
**How to try it:** `pnpm build && pnpm start`, then `curl -sI localhost:3000` (shows the three headers) and `pnpm playtest smoke` (passed with the CSP enforced). Live: Actions → Deploy QuestPal after the autopilot's push

## F02 — API Docker image and smoke test (2026-12-05)
**What changed:**
- `apps/api/Dockerfile`, adapted from the kit. A build stage installs and builds `@questpal/api...` from the repo root, then runs `pnpm deploy --prod /out`. The runtime stage is `node:26-slim` as `node` (uid 1000), with `NODE_OPTIONS=--max-old-space-size=192` (under `mem_limit` 320m) and a `HEALTHCHECK` on `/api/health`. `.dockerignore` keeps out `apps/web`, `evals`, `docs`, `scripts`, `deploy`, every `node_modules` and `dist`, `.claude`, `CLAUDE.md`, any `.env*`, `.pem`, `.key` or `.npmrc`, and `.git`
- `src/main.ts` closes the app on SIGTERM or SIGINT and exits, with a 4 s cap. Node is PID 1 in the container, so it has no default SIGTERM action
- `scripts/docker-smoke.sh` comes from the kit. It builds the image with `-f apps/api/Dockerfile` and runs it with compose's port, `mem_limit` and literal env. It then checks `pnpm smoke <url> --api-only`, that the process is not root, that a `HEALTHCHECK` exists and is not unhealthy, and that a stop takes under 5 s. Wired as `pnpm smoke:docker`
- `scripts/smoke.ts <base-url> [--api-only]` checks that `/api/health` answers `{ok: true}` and that the landing page is HTML titled QuestPal. Wired as `pnpm smoke`. It prints only the status and content type on failure
**Decisions:** DECISIONS 16–19 (Dockerfile location and pnpm without corepack, SIGTERM in code, 320m stays unmeasured until F81, `--api-only` for the container)
**New dependencies:** none
**Notes for next session:**
- Docker commands are denied in unattended sessions, so the image has never been built.
- Instead, the build stage's commands ran outside Docker in `.playtest/docker-sim/`: filtered install, build and `pnpm deploy --prod`. The output served `/api/health`, the `HEALTHCHECK` one-liner exited 0, and SIGTERM stopped it in 5 ms.
- `pnpm smoke` passed against `pnpm start` (both checks) and against the deployed API with `--api-only`. It failed as expected on `/` without the flag, and exited 2 on a URL without a scheme.
- The first real build happens in a Kim check or in F03's deploy workflow (step `build and smoke-test the image`).
- A new workspace package that the API imports must get its `package.json` COPY line in the Dockerfile's install layer.
- A new required env var must get a fake in `EXTRA_ENV` in `scripts/docker-smoke.sh`.
**How to try it:**
- `pnpm build && pnpm start`, then `pnpm smoke http://localhost:3000`.
- With Docker installed: `pnpm smoke:docker`.

## F01 — Project skeleton, tooling and CI (2026-12-05)
**What changed:**
- pnpm workspace: `apps/api` (NestJS 12, `GET /api/health` → `{ok: true}`, Nest's JSON 404 elsewhere, `config/env.ts` with PORT), `apps/web` (Next.js 16.5 App Router, Tailwind 4, the copied `tokens.css` behind `@theme inline`, Atkinson Hyperlegible Next, Fraunces and JetBrains Mono through `next/font`, `data-skin="fantasy"`, a token-only placeholder), and placeholder `packages/{shared,rules,prompts}` and `evals/`
- `pnpm dev` and `pnpm start` run both apps (web :3000, API :3001); Next rewrites `/api/*` to :3001 except on Vercel, where F03's `apps/web/vercel.json` does it
- Playtest harness on plain `playwright` (`scripts/playtest/`), `pnpm playtest smoke` checks the placeholder at 390×844, the skin, the self-hosted font, the `/api` rewrite and no console errors
- `ci.yml`: `pnpm/action-setup`, `cache: pnpm`, then a `playwright smoke` step (build, start, smoke; screenshots uploaded on failure). ESLint blocks I/O, clock and `Math.random` in `packages/rules/src`
**Decisions:** DECISIONS 10–15 (TS 6.0 and ESLint 9 pins, swc for the API, package export conditions, spacing tokens, CI trigger, ignored generated files)
**New dependencies:** `next`, `react`, `react-dom` (web, spec §13); `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs` (API and Nest's peers); `tailwindcss`, `@tailwindcss/postcss` (spec §13); `@types/react`, `@types/react-dom`, `@types/node` (types); `typescript` 6.0 (DECISIONS 10); `vitest` (spec §13); `eslint` 9, `@eslint/js`, `typescript-eslint`, `eslint-config-next`, `eslint-config-prettier`, `globals`, `prettier` (lint and format); `@swc/core`, `@swc/cli`, `@swc-node/register`, `unplugin-swc` (decorator metadata for Nest, DECISIONS 11); `playwright` (playtest harness); `tsx` (runs the playtest scripts)
**Notes for next session:** pnpm 12 refuses unapproved build scripts: a new dependency with one fails `pnpm add` with `ERR_PNPM_IGNORED_BUILDS`; approve it with `pnpm approve-builds <pkg>` (writes `allowBuilds` in `pnpm-workspace.yaml`) only if it needs one. Nest code imports with `.js` extensions (ESM, NodeNext). `next build` fetches the Google fonts at build time, so it needs the network. The CI `playwright install --with-deps` path has not run on GitHub yet; the first push shows it
**How to try it:** `pnpm install`, then `pnpm dev` and open http://localhost:3000 (placeholder) and http://localhost:3000/api/health; `pnpm build && pnpm start` in one terminal, `pnpm playtest smoke` in another; screenshots in `.playtest/smoke/`
