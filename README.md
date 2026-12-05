# QuestPal

Kid-friendly tabletop adventures where Claude is the Dungeon Master and a rules engine keeps score.

- Client: https://questpal.kimnejudne.dev (Next.js on Vercel, project `kim-nejudne-projects/questpal`, root directory `apps/web`, Next.js preset)
- API: https://api.questpal.kimnejudne.dev (NestJS in one Docker container on the droplet, behind nginx, host port `127.0.0.1:3010` → container `3001`)
- Database: Neon Postgres

## Develop

```
pnpm install
pnpm dev            # web on :3000, API on :3001; /api/* is rewritten to the API
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm smoke <url>    # /api/health and the landing page; --api-only for the API alone
pnpm smoke:docker   # build the API image and check it with the droplet's settings (needs Docker)
```

## Runbook

### Deploy

A push to `main` runs `.github/workflows/deploy.yml` (Markdown and `docs/` changes are skipped):

1. `checks`: format, lint, typecheck, tests.
2. `droplet`: builds `questpal:<short sha>` on the runner, smoke-tests it (`scripts/docker-smoke.sh`), ships it with `docker save | ssh docker load` as the `deploy` user, copies `deploy/compose.deploy.yaml` to `/opt/questpal/compose.yaml` and `.env.example` to `/opt/questpal/env.example`, then:
   - stops with `ABORT: missing env: …` (nothing changed) if a name without `# optional` in `.env.example` is unset in `/opt/questpal/.env`;
   - waits up to 10 min for live connections on `:3010` to drain (`ABORT: N live connection(s) after 10 min` otherwise);
   - sets `IMAGE_TAG` in `.env`, runs `docker compose up -d`, waits for `http://127.0.0.1:3010/api/health`, and rolls `IMAGE_TAG` back to the previous tag if it never becomes healthy.
3. `vercel`: `vercel pull`, `vercel build`, `vercel deploy --prebuilt --prod`, waits for the page and `/api/health` through the rewrite (rolls back to the previous production deployment otherwise), then `pnpm smoke https://questpal.kimnejudne.dev`.

The Vercel project has no Git connection: only this workflow deploys it.

To deploy by hand: Actions → Deploy QuestPal → Run workflow with an empty `tag`. Tick `force` to restart even with live connections (it ends them).

### Roll back

- API: Actions → Deploy QuestPal → Run workflow with `tag` set to an earlier short sha that is still on the box (`docker images questpal` lists them). It skips the checks and the build, re-points `IMAGE_TAG` and gates on health. It does not touch the client.
- Client: `vercel rollback <deployment-url-or-id> --scope kim-nejudne-projects` (list with `vercel ls questpal --scope kim-nejudne-projects`), or Instant Rollback in the Vercel dashboard.
- The schema never rolls back: migrations are additive, so an older image runs on a newer schema.

### Environment

The API reads `/opt/questpal/.env` (owned by `deploy`, mode 600) through compose's `env_file`; `compose.yaml` adds `TRUST_PROXY` and `NODE_OPTIONS`. `.env.example` lists every name; the ones without `# optional` must be set before a deploy will swap.

- Required (spec §13, enforced since F04): `DATABASE_URL` (Neon pooled), `DATABASE_URL_UNPOOLED` (Neon direct; start-up migrations run over it under an advisory lock), `BETTER_AUTH_SECRET` and `COOKIE_SECRET` (32+ characters each), `WEB_ORIGIN`. A bad or missing one stops the container with one `Start-up failed: Invalid environment: <NAME> …` line in `docker logs`
- Optional (the feature reports "not configured"): `PORT`, `ANTHROPIC_API_KEY_DEMO`, `ANTHROPIC_API_KEY_FAMILY`, `ANTHROPIC_API_KEY_RESERVE`, `VOYAGE_API_KEY`, `TURNSTILE_SECRET_KEY`, `NTFY_TOPIC`, `EVAL_INGEST_TOKEN`; `BACKUP_REMOTE` is read only by the backup script (see Backups)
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

## License

Code: MIT. Dragonfall Keep and hand-written content: CC BY-NC 4.0, credited to Kim.

Icons: [Noto Emoji](https://github.com/googlefonts/noto-emoji) by Google, Apache License 2.0 (`apps/web/public/icons/LICENSE`).
