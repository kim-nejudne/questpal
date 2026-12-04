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

<!-- entries below, newest first -->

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
