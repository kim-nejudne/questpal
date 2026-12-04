# Decisions

Only Kim changes `docs/spec.md`, with `scripts/spec-edit.sh`. Gaps and conflicts found while building go here, newest last. Code that relies on a row cites it (`// SPEC-QUESTION: DECISIONS 12`); add the row before citing it.

## Open spec questions

Mirrored from the spec's open questions. Until Kim says otherwise, a feature that hits one uses the recommendation and records it under "Decisions made".

## Decisions made

| # | Date | Feature | Decision | Why |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-05 | bootstrap | Client live at `questpal.kimnejudne.dev` on Vercel (`kim-nejudne-projects/questpal`, no Git connection, deployed by the workflow's `vercel` job; `vercel.json` rewrites `/api/*` and `/api/health` to the API, so the browser sees one origin). API at `api.questpal.kimnejudne.dev` on Kim's droplet, host port `127.0.0.1:3010` (checked free with `ss -ltn`), stack dir `/opt/questpal` (root:deploy, 1775) with its `.env`; nginx vhost and certbot certificate installed in prep; the vhost is `deploy/nginx/questpal.conf` | Root steps can't run unattended; the deploy uses only the `deploy` user |
| 2 | 2026-12-05 | bootstrap | Unattended runs queue person-only checks under "Kim checks" in PROGRESS.md and mark the feature done; anything that must not ship without Kim's approval carries a `Gate:` line in the roadmap instead | A start-to-finish run must not block on a person, but approvals are not checks |
| 3 | 2026-12-05 | bootstrap | Real keys exist only in `/opt/questpal/.env` and GitHub secrets. Code reads env vars; tests and development use fakes | Build sessions never see real keys |
| 4 | 2026-12-05 | bootstrap | pnpm, not npm: the rendered `ci.yml` and the deploy kit assume npm (`cache: npm`, no pnpm on the runner). F01 adds `pnpm/action-setup` and `cache: pnpm` to `ci.yml`; F03 does the same in `deploy.yml`, keeping every job and step name | The spec's stack is a pnpm workspace (§13) |
| 5 | 2026-12-05 | bootstrap | `vercel.json` lives in `apps/web/` (the Vercel project's root directory), with the Next.js preset; the kit's Vite build, output directory and SPA fallback lines are dropped | Vercel reads `vercel.json` from the project's root directory; Next.js does its own routing |
| 6 | 2026-12-05 | bootstrap | `deploy/compose.deploy.yaml` sets `TRUST_PROXY: '2'` (Vercel's rewrite, then nginx), hand-edited after rendering; requests that reach the API host directly can claim any address, so per-IP limits are a convenience and Turnstile plus the dollar caps are the backstop | Spec §9.3 "Client IP"; the template counts only nginx |
| 7 | 2026-12-05 | bootstrap | SSE responses set `X-Accel-Buffering: no` and `Cache-Control: no-cache` and send a comment heartbeat every 25 s | The vhost keeps nginx's response buffering and a 120 s `proxy_read_timeout`; without these, family streams stall or drop every 2 minutes |
| 8 | 2026-12-05 | bootstrap | Health is `/api/health` (no database) for the container `HEALTHCHECK`, the deploy gates and UptimeRobot; `/api/health/db` only for the smoke test and `/admin` | Spec §13 Monitoring: Neon's free compute hours |
| 9 | 2026-12-05 | bootstrap | Nightly backup: `/usr/local/sbin/questpal-backup` (copy in `deploy/backup/`) runs from `/etc/cron.d/questpal-backup` at 03:30 UTC, `pg_dump` 17 (PGDG `postgresql-client-17`, matching Neon's Postgres 17) over `DATABASE_URL_UNPOOLED`, 7 gzipped copies in `/opt/questpal/backups` (root, 700), ntfy alert on failure. Installed by hand in prep; the deploy never touches it | Spec §13 Backups; Neon's free tier keeps only a short restore window |
| 10 | 2026-12-05 | F01 | TypeScript pinned to 6.0.x and ESLint to 9.x, not the latest majors (TS 7, ESLint 10) | typescript-eslint and eslint-config-next accept TypeScript `<6.1.0`; eslint-config-next's import, jsx-a11y and react plugins don't declare ESLint 10. Move up when they do |
| 11 | 2026-12-05 | F01 | The API is compiled with swc (`swc src -d dist`), run in dev with `@swc-node/register`, and tested through `unplugin-swc`; `tsc` only typechecks | Nest's constructor injection needs `emitDecoratorMetadata`, which esbuild (tsx, Vitest's default) doesn't emit |
| 12 | 2026-12-05 | F01 | Workspace packages export `types` and `development` from `src/index.ts` and `default` from `dist/index.js` (built by `tsc` in `pnpm build`). Vitest and `pnpm dev` (`node --conditions=development`) read the source; `pnpm start` and the image read `dist`. A web import of a package adds it to `transpilePackages` in `next.config.ts` | One typecheck with no prior build; production runs plain JS |
| 13 | 2026-12-05 | F01 | Tailwind's spacing names map to the tokens (`--spacing-6: var(--space-6)`, the 4 px grid), so `p-6` is `--space-6`; only the token steps (1–6, 8, 10, 12) are on the grid | DESIGN.md: only tokens; tokens.md "Tailwind mapping" |
| 14 | 2026-12-05 | F01 | `ci.yml` keeps the rendered `push: branches: [main]` plus `pull_request` | Build sessions push only to `main` (spec §11.3), so this is every push |
| 15 | 2026-12-05 | F01 | `apps/web/AGENTS.md` (written by `next dev`) and `next-env.d.ts` are gitignored | Agent files stay local; the web typecheck passes without the generated types |
