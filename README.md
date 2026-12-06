# QuestPal

Kid-friendly tabletop adventures where Claude is the Dungeon Master and a rules engine keeps score.

**Live: https://questpal.kimnejudne.dev** · [Play the demo](https://questpal.kimnejudne.dev/demo) on a phone (about 8 minutes, no sign-up) · [Eval results on `/lab`](https://questpal.kimnejudne.dev/lab)

## What it is

Families play on a shared TV "table", with each kid on their own phone or tablet. Kids speak or tap their actions, roll dice on screen, and watch their character sheet update by itself. Campaigns come from a library (starting with _Dragonfall Keep_) or are generated from a theme and approved by a parent before play. Portfolio visitors get a short one-shot on their phone, and the wrench panel ("under the hood") shows every turn's tool calls, rules-engine decisions, guardrail verdicts, tokens and cost.

It fixes three problems from running a kids' game in a Claude chat: hand-tracking HP and gold, copying session logs between chats, and replies too long for a 9-year-old.

## Architecture

```mermaid
flowchart LR
  subgraph Devices["Browsers"]
    visitor["Visitor's phone<br/>(guest demo)"]
    tv["TV table"]
    seats["Kids' phones and tablets"]
    parent["Parent<br/>(library, workshop, admin)"]
  end

  subgraph Vercel["Vercel"]
    web["apps/web<br/>Next.js static shells<br/>no secrets, no server fetches"]
  end

  subgraph Droplet["DigitalOcean droplet: nginx → one Docker container"]
    api["apps/api (NestJS)<br/>turns · guardrails · spend · SSE"]
    rules["packages/rules<br/>pure rules engine"]
    llm["LlmService<br/>the only Anthropic caller"]
    api --> rules
    api --> llm
  end

  neon[("Neon Postgres + pgvector<br/>state, event log, ledger")]
  anthropic["Anthropic API<br/>Opus · Sonnet · Haiku<br/>one key per workspace"]
  voyage["Voyage embeddings"]
  ntfy["ntfy phone alerts"]
  gha["GitHub Actions<br/>checks · evals · deploy"]

  Devices -- "pages, /api/* (rewrite)" --> web
  web -- "/api/*" --> api
  tv & seats -- "SSE streams" --> api
  llm --> anthropic
  api --> neon
  api --> voyage
  api --> ntfy
  gha -- "eval results" --> api
```

A pnpm workspace in TypeScript: `apps/web` (Next.js App Router, Tailwind v4), `apps/api` (NestJS, Drizzle), `packages/rules` (the engine), `packages/shared` (Zod schemas, the player projection, models and prices), `packages/prompts` (versioned prompts) and `evals/`. The browser only ever talks to `/api/*`; every secret lives in the API container.

## The LLM narrates, code enforces

The DM never sets a number. It asks for changes through typed tools, and a deterministic engine decides what happens. One turn ([`turn.service.ts`](apps/api/src/turns/turn.service.ts)):

1. **Pre-checks.** The kill switch, the spend caps (worst case reserved), the rate limits, and the input guard on free text ([`input-guard.ts`](apps/api/src/guardrails/input-guard.ts): code checks, then a Haiku classifier).
2. **Tool calls.** The model calls tools such as `resolve_attack`, `heal`, `change_gold` or `move_party`, defined once in Zod and sent as JSON Schema ([`dm/tools.ts`](apps/api/src/dm/tools.ts)). Each call is parsed, then run through `apply(state, command, rng)` in [`packages/rules/src/apply.ts`](packages/rules/src/apply.ts). It returns the new state and events, or a rejection the model reads as a tool error (the [`REJECTIONS`](packages/rules/src/apply.ts) list: "not enough gold", "that item isn't in this chapter's loot", and so on). Ask the demo DM for 1000 gold and watch the wrench panel show the rejection.
3. **Narration and `end_turn`.** The narration is followed by a terminal `end_turn` carrying at most three choices with icons from a closed enum. A turn makes at most 4 calls, and the last one is forced to `end_turn`.
4. **Output check.** A Haiku check reads every reply ([`output-guard.ts`](apps/api/src/guardrails/output-guard.ts)). The demo streams the reply and retracts it on a failure. Family play generates, checks, then reveals, so kids only ever see checked text.
5. **Settle and publish.** The real `usage` settles the spend. The engine's events go into a Postgres event log that replays to the same state ([`play.repository.ts`](apps/api/src/play/play.repository.ts)), and every device gets them over SSE through the player projection.

The engine is pure: no I/O, no clock, and the RNG is an argument ([`rng.ts`](packages/rules/src/rng.ts)). The same state, command and seed always give the same result. That is why the same engine also runs the balance simulation ([`simulate.ts`](packages/rules/src/simulate.ts)) and the evals.

Players never see DM-only data. [`projection.ts`](packages/shared/src/projection.ts) (`projectGame`, `projectEvent`) strips secrets, undiscovered places and costs, and turns monster HP into "Fine / Scratched / Wobbly / Ready to run" before anything reaches a phone or the TV.

The prompt is cache-ordered into four breakpoints (tools, DM core, campaign, session) ahead of the memory block and an uncached state snapshot ([`dm/context.ts`](apps/api/src/dm/context.ts)). A Haiku rolling summary folds the oldest rounds once more than 8 raw rounds remain, and family campaigns recall older sessions through Voyage embeddings ([`apps/api/src/memory`](apps/api/src/memory)).

## Evals and `/lab`

- **Suites** ([`evals/`](evals/README.md)): each scenario plays through the API's own turn pipeline (guards, tool loop, engine, output check) on an in-memory Postgres, then checks the result in code. The DM suite covers tool accuracy, kid safety on every theme, spoiler fishing, prompt injection and off-topic requests, with hard gates. There are also suites for the classifier set, a Haiku judge calibrated against labels, and RAG memory.
- **$0 on every push.** CI replays recorded model replies (the fakes in [`apps/api/src/llm/fake`](apps/api/src/llm/fake)). A push that touches prompts, DM tools or the LLM layer runs a live smoke suite on Sonnet ([`.github/workflows/evals.yml`](.github/workflows/evals.yml)). Live runs use a separate testing key and stop at a $19 ledger.
- **Before/after measurements** ([`packages/shared/src/measurements.ts`](packages/shared/src/measurements.ts), [`evals/src/measure.ts`](evals/src/measure.ts)): each AI feature has a measured "before" and "after". Examples are a prose DM versus typed tools on the final HP, gold and items of scripted fights, caching on cost and time to first token, guardrails on blocked attacks and false positives, age targets on reading grade, Haiku versus Sonnet recaps, and spotlight hints on turn-share balance.
- **[`/lab`](https://questpal.kimnejudne.dev/lab)** publishes the latest results, each with its date, model, prompt hash and cost.

## Cost caps

The whole project runs on a $100 API budget. Spend caps can't be exceeded by construction:

- [`LlmService`](apps/api/src/llm/llm.service.ts) is the only caller of the Anthropic SDK. Each call first reserves its worst-case cost under a database lock ([`spend.service.ts`](apps/api/src/spend/spend.service.ts) `reserve`). It settles from the reply's `usage` afterwards, and a sweep settles any reservation older than 5 minutes at its reserved amount. A category that is capped, or has no key, refuses before calling.
- The caps ([`caps.ts`](apps/api/src/spend/caps.ts)): demo $45 lifetime, $7.50 a month, $1.50 a day and $0.30 a session; family play $25, on Opus until $20 and then on Sonnet; testing $19; a $3 offline-generation reserve. The demo also has per-visitor and per-IP limits, Cloudflare Turnstile, and a 280-character input box. A typical demo costs about $0.16.
- Each category uses its own Anthropic key in its own Console workspace with a spend limit, as a backstop. ntfy alerts fire on spend thresholds, and a kill switch in `/admin` turns the demo off and shows a recorded replay instead.

## Safety and privacy

There are five guardrail layers: code checks; a Haiku input classifier (buttons skip it); `<player_action>` delimiters with stay-in-character rules; the engine validating every state change; and a Haiku output check on every reply. Model text renders as plain text nodes. Read-aloud speaks only replies that passed the check. Personal information a kid types is blocked before the DM sees it and is never stored. Every family query is scoped by the parent session or the seat token. Guest data expires on a schedule ([`retention`](apps/api/src/retention)), and logs carry no keys, player text, names or IPs.

### What production would need

QuestPal is a portfolio project for one family and visitors to a short demo. These are not built:

- COPPA and GDPR-K verifiable parental consent; an age-appropriate design code review
- Data processing agreements with Anthropic, Voyage and the speech-recognition vendors; zero-data-retention API terms
- Child-safety escalation procedures for disclosures, with trained human review
- A legal privacy policy and terms; abuse reporting
- Billing, payments, and public sign-up with email verification
- A scalable realtime layer, multi-region hosting, managed backups and a status page
- An external accessibility audit
- Content moderation tooling for user-generated campaigns at scale

## Deployment

- Client: https://questpal.kimnejudne.dev (Next.js on Vercel, project `kim-nejudne-projects/questpal`, root directory `apps/web`, Next.js preset)
- API: https://api.questpal.kimnejudne.dev (NestJS in one Docker container on the droplet, behind nginx, host port `127.0.0.1:3010` → container `3001`)
- Database: Neon Postgres

## Develop

```
pnpm install
pnpm dev            # web on :3000, API on :3001; /api/* is rewritten to the API
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm smoke <url>    # health, db health, demo status, /lab data, and the landing, /demo and /lab pages; --api-only for the API alone
pnpm smoke:docker   # build the API image and check it with the droplet's settings (needs Docker)
pnpm --filter "@questpal/api..." build && pnpm --filter @questpal/api memory:load   # the API's peak memory under 8 demo sessions and a 4-device table
```

## Runbook

### Deploy

A push to `main` runs `.github/workflows/deploy.yml` (Markdown and `docs/` changes are skipped):

1. `checks`: format, lint, typecheck, tests. Beside it, `web build`: `vercel pull` and `vercel build`, packed with the files its functions name outside `.vercel/output` (`scripts/vercel-output.ts pack`), checked unpacked on its own (`check`) and kept as a run artifact.
2. `droplet` (only once `checks` and `web build` pass, so a client that can't build never leaves a new API live): builds `questpal:<short sha>` on the runner, smoke-tests it (`scripts/docker-smoke.sh`), ships it with `docker save | ssh docker load` as the `deploy` user, copies `deploy/compose.deploy.yaml` to `/opt/questpal/compose.yaml` and `.env.example` to `/opt/questpal/env.example`, then:
   - stops with `ABORT: missing env: …` (nothing changed) if a name without `# optional` in `.env.example` is unset in `/opt/questpal/.env`;
   - waits up to 10 min for live connections on `:3010` to drain (`ABORT: N live connection(s) after 10 min` otherwise);
   - sets `IMAGE_TAG` in `.env`, runs `docker compose up -d`, waits for `http://127.0.0.1:3010/api/health`, and rolls `IMAGE_TAG` back to the previous tag if it never becomes healthy.
3. `vercel`: `vercel pull`, unpacks `web build`'s output, `vercel deploy --prebuilt --prod --skip-domain`, `vercel promote`s it, checks the domain serves it, waits for the page and `/api/health` through the rewrite, then `pnpm smoke https://questpal.kimnejudne.dev`.
4. `restore` (only when `droplet` ran and `vercel` didn't go green, cancelled runs included): promotes the production deployment `web build` recorded as live before the run if the domain serves another, then, once the client is back, runs `deploy/swap.sh` with `force` to put `IMAGE_TAG` back to the tag `droplet` recorded. A failure on either side leaves both at the versions that were live before the run. If the client can't be restored, the API stays new (it serves the old client; a new client on an old API is unsupported) and the run stays red.

The Vercel project has no Git connection: only this workflow deploys it.

To deploy by hand: Actions → Deploy QuestPal → Run workflow with an empty `tag`. Tick `force` to restart even with live connections (it ends them).

### Roll back

- API: Actions → Deploy QuestPal → Run workflow with `tag` set to an earlier short sha that is still on the box (`docker images questpal` lists them). It skips the checks and the build, re-points `IMAGE_TAG` and gates on health. It does not touch the client.
- Client: `vercel promote <deployment-url-or-id> --scope kim-nejudne-projects` (list with `vercel ls questpal --scope kim-nejudne-projects`). Prefer it to `vercel rollback` or Instant Rollback, which turn off the domain's auto-assignment (the workflow promotes explicitly, so it ships either way).
- The schema never rolls back: migrations are additive, so an older image runs on a newer schema.

### Environment

The API reads `/opt/questpal/.env` (owned by `deploy`, mode 600) through compose's `env_file`; `compose.yaml` adds `TRUST_PROXY` and `NODE_OPTIONS`. `.env.example` lists every name; the ones without `# optional` must be set before a deploy will swap.

- Required (spec §13, enforced since F04): `DATABASE_URL` (Neon pooled), `DATABASE_URL_UNPOOLED` (Neon direct; start-up migrations run over it under an advisory lock), `BETTER_AUTH_SECRET` and `COOKIE_SECRET` (32+ characters each), `WEB_ORIGIN`. A bad or missing one stops the container with one `Start-up failed: Invalid environment: <NAME> …` line in `docker logs`
- Modes (optional, default `fake`; production sets both to `live`): `LLM_MODE` (scripted replies, no API calls) and `EMBEDDINGS_MODE` (hash embeddings)
- Optional (the feature reports "not configured"): `PORT`, `ANTHROPIC_API_KEY_DEMO`, `ANTHROPIC_API_KEY_FAMILY`, `ANTHROPIC_API_KEY_RESERVE`, `VOYAGE_API_KEY`, `TURNSTILE_SECRET_KEY`, `NTFY_TOPIC`, `EVAL_INGEST_TOKEN`; `BACKUP_REMOTE` is read only by the backup script (see Backups)
- Dev and CI only, ignored on Postgres (leave unset on the droplet): `PGLITE_FLAGS_ON`, `PGLITE_DEMO_LIMITS` (`apps/api/dev.env`)
- Memory: `compose.yaml` sets `mem_limit: 320m` and `--max-old-space-size=160` from a measured peak of 238 MB (DECISIONS 104); `docker stats questpal-app-1` shows the live figure
- Set by the workflow: `IMAGE_TAG`
- Web (public, committed in `apps/web/next.config.ts`): `NEXT_PUBLIC_API_ORIGIN`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
- GitHub secrets: `SSH_HOST`, `SSH_USER`, `SSH_KEY`, `SSH_KNOWN_HOSTS`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`; for evals `ANTHROPIC_API_KEY_TESTING`, `EVAL_INGEST_TOKEN`

### Backups

Neon keeps its own short restore window. On top of that, `deploy/backup/questpal-backup.sh` runs nightly at 03:30 UTC from root's cron on the droplet. It runs `pg_dump` 17 over `DATABASE_URL_UNPOOLED` from `/opt/questpal/.env` and keeps 7 gzipped copies in `/opt/questpal/backups` (root, 700). When `BACKUP_REMOTE` is set in the same `.env`, it then mirrors those 7 copies (`rclone sync`) to that rclone remote. The remote must be a `crypt` remote over B2, because `/privacy` promises an encrypted copy; the script refuses any other kind. Any failure sends a "QuestPal backup failed" ntfy alert to `NTFY_TOPIC` and exits 1. A failed upload keeps the droplet copy. The deploy never touches any of this.

Install or update (as root, from a checkout or a copied file):

```
apt install postgresql-client-17 rclone      # PGDG apt repo for -17
install -m 700 deploy/backup/questpal-backup.sh /usr/local/sbin/questpal-backup
install -m 644 deploy/backup/questpal-backup.cron /etc/cron.d/questpal-backup
/usr/local/sbin/questpal-backup && ls -l /opt/questpal/backups
```

Off-site copy (Backblaze B2):

1. In B2, create a private bucket (e.g. `questpal-backups`), and an application key restricted to that bucket with read and write access.
2. As root, run `rclone config` and add a remote `b2` (type `b2`, the key id and key). Then add `questpal-crypt` (type `crypt`, remote `b2:questpal-backups`, filename encryption `standard`, a generated password and salt). Keep both crypt secrets in your password manager: without them, the B2 copies can't be read.
3. Add `BACKUP_REMOTE=questpal-crypt:` to `/opt/questpal/.env`. The API ignores it.
4. Run `/usr/local/sbin/questpal-backup`, then `rclone ls questpal-crypt:`. You should see the same 7 names as `/opt/questpal/backups`, and `rclone ls b2:questpal-backups` shows only scrambled names.

Restore (drill into a scratch Neon branch, never into production):

```
# Neon console: Branches → New branch "restore-drill"; on it, Databases → New database "restore".
rclone copy questpal-crypt:questpal-<date>.sql.gz /tmp/     # or use /opt/questpal/backups
zcat /tmp/questpal-<date>.sql.gz | /usr/lib/postgresql/17/bin/psql -v ON_ERROR_STOP=1 "<restore-drill direct URL, database restore>"
```

Compare a few row counts with production (`select count(*) from families; … playthroughs; … events;`), then delete the branch.

### Break glass (by hand on the droplet)

```
ssh deploy@<droplet>
cd /opt/questpal
docker images questpal --format '{{.Tag}}  {{.CreatedSince}}'   # tags on the box
grep '^IMAGE_TAG=' .env                                            # the live tag
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=<tag>/' .env && docker compose up -d
curl -s http://127.0.0.1:3010/api/health                           # {"ok":true}
docker compose logs --tail 100 app
docker compose down                                                # stop; nginx serves its 503 placeholder
```

To build and ship an image without GitHub (from a checkout with Docker):

```
scripts/docker-smoke.sh questpal:<tag>
docker save questpal:<tag> | gzip -1 | ssh deploy@<droplet> 'gunzip | docker load'
```

then re-point `IMAGE_TAG` as above. nginx's vhost (`deploy/nginx/questpal.conf`) and the nightly backup (`deploy/backup/`, see Backups) are root's and installed by hand; the deploy never touches them.

## Credits and licenses

- **Code:** MIT ([`LICENSE`](LICENSE)).
- **Content:** _Dragonfall Keep_ (the DM Binder and Hero Handbook in `docs/`) and other hand-written game content are licensed [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/), credited to Kim.
- **Icons:** [Noto Emoji](https://github.com/googlefonts/noto-emoji) by Google, Apache License 2.0 (`apps/web/public/icons/LICENSE`).
- **Fonts** (served through `next/font` from [Google Fonts](https://fonts.google.com)): Atkinson Hyperlegible Next, Fraunces, Fredoka, JetBrains Mono, Audiowide, Bangers, Bungee, Mystery Quest, Oxanium and Pirata One under the SIL Open Font License 1.1. Chewy is under the Apache License 2.0.
- **Built with** Claude (Anthropic) as the DM, Voyage AI embeddings, Next.js, NestJS, Drizzle, Zod, Neon, Vercel and Cloudflare Turnstile.
