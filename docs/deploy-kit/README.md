# Deploy kit

Rendered by the bootstrap for F03 and F02. These are starting points, not live files:

| File | Moves to | Feature |
| --- | --- | --- |
| `Dockerfile.node` | `Dockerfile` | F02 |
| `docker-smoke.sh` | `scripts/docker-smoke.sh` | F02 |
| `deploy.yml` | `.github/workflows/deploy.yml` | F03 |
| `vercel.json` | `vercel.json` (rewrites `/api/*` and `/api/health` to `https://api.questpal.kimnejudne.dev`; the client calls `/api/...`, never the API's host) | F03 |

Keep in `deploy.yml`: the job names `checks` and `droplet`, the step name `build and smoke-test the image`, the check step names, and the line `ABORT: N live connection(s) after 10 min`; in the client's job, the job name `vercel` and the step name `vercel build`. `scripts/autopilot.sh` matches them to tell a code failure (repair session) from an infrastructure one (one re-run) and to force a deploy past live connections.

Already live, do not change: `deploy/nginx/questpal.conf` (installed on the droplet in prep; nginx is root's), `deploy/compose.deploy.yaml` (shipped by the workflow; the smoke test reads its port and `mem_limit`).

GitHub secrets set in prep: `SSH_HOST`, `SSH_USER` (`deploy`), `SSH_KEY` (a key for this repo only), `SSH_KNOWN_HOSTS`, and for the client `VERCEL_TOKEN` (Kim's token, scoped to `kim-nejudne-projects`), `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`. App secrets live only in `/opt/questpal/.env` on the droplet; the container reads them through `env_file`.

The release check (the roadmap's last feature) deletes this folder once every file is in place.
