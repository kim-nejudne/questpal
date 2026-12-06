#!/usr/bin/env bash
# Container smoke check (F02): build the image, run it with the droplet's settings and
# memory limit (read from deploy/compose.deploy.yaml, so a dropped key fails here) against a
# throwaway Postgres 17 + pgvector (F04: it migrates at start-up), and prove it serves /api/health
# /api/health/db, the demo's status and /lab's data (pnpm smoke <url> --api-only), runs as non-root, reports healthy and stops on
# SIGTERM in under 5 s. Removes both containers and their network on exit.
#
#   pnpm smoke:docker [image-tag]      # or scripts/docker-smoke.sh [image-tag]
#
# Needs Docker. The deploy workflow runs it on the runner before the image ships.
set -euo pipefail

cd "$(dirname "$0")/.."
TAG="${1:-questpal:smoke}"
NAME="questpal-smoke-$$"
DB="questpal-smoke-db-$$"
NET="questpal-smoke-$$"
PORT="${SMOKE_PORT:-3998}"
BASE="http://127.0.0.1:$PORT"
COMPOSE=deploy/compose.deploy.yaml
# Environment the image needs to boot without real keys (fake mode). Features that add required
# vars add fakes here; production gets real values from the droplet instead. The production image
# has no PGlite (DECISIONS 24), so the database is a real Postgres container on a private network.
DB_URL="postgres://postgres:smoke-only@$DB:5432/postgres"
EXTRA_ENV=(
  "DATABASE_URL=$DB_URL"
  "DATABASE_URL_UNPOOLED=$DB_URL"
  "BETTER_AUTH_SECRET=smoke-only-better-auth-secret-not-real"
  "COOKIE_SECRET=smoke-only-cookie-secret-not-a-real-one"
  "WEB_ORIGIN=http://localhost:3000"
)

fail() {
  echo "FAIL: $*" >&2
  docker logs "$NAME" >&2 || true
  exit 1
}
trap 'docker rm -f "$NAME" "$DB" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true' EXIT

MEM_LIMIT=$(sed -n "s/^ *mem_limit: *['\"]\{0,1\}\([^'\"]*\)['\"]\{0,1\} *$/\1/p" "$COMPOSE")
HOST_PORT=$(sed -n "s/^ *- *['\"]\{0,1\}127\.0\.0\.1:\([0-9]*\):3001['\"]\{0,1\} *$/\1/p" "$COMPOSE")
[ -n "$MEM_LIMIT" ] || fail "$COMPOSE does not set mem_limit"
[ "$HOST_PORT" = 3010 ] || fail "$COMPOSE does not bind 127.0.0.1:3010 to the container's 3001"
echo "ok   $COMPOSE: 127.0.0.1:3010 -> 3001, mem_limit $MEM_LIMIT"

# Literal `KEY: 'value'` lines under `environment:` (never ${...} references) go to the container.
mapfile -t COMPOSE_ENV < <(awk '
  /^ *environment:/ { on = 1; ind = match($0, /[^ ]/); next }
  on && match($0, /[^ ]/) <= ind { on = 0 }
  on && /^ *[A-Z_][A-Z0-9_]*: / && $0 !~ /\$\{/ {
    line = $0; sub(/^ */, "", line); split(line, kv, /: */)
    v = substr(line, length(kv[1]) + 2); sub(/^ */, "", v); gsub(/^['\''"]|['\''"]$/, "", v)
    print kv[1] "=" v
  }' "$COMPOSE")
ENV_ARGS=()
for kv in "${COMPOSE_ENV[@]}" "${EXTRA_ENV[@]}"; do ENV_ARGS+=(-e "$kv"); done

echo "== build $TAG"
docker build -q -f apps/api/Dockerfile -t "$TAG" . >/dev/null

echo "== postgres 17 + pgvector on network $NET"
docker network create "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" -e POSTGRES_PASSWORD=smoke-only pgvector/pgvector:pg17 >/dev/null
# The image's init runs a socket-only server first; TCP answers only once the real one is up.
for _ in $(seq 1 120); do
  docker exec "$DB" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 0.5
done
docker exec "$DB" pg_isready -q -h 127.0.0.1 -U postgres || fail "postgres never became ready"
echo "ok   postgres is ready"

echo "== run on :$PORT (--memory $MEM_LIMIT, ${#ENV_ARGS[@]} env args)"
docker run -d --name "$NAME" --network "$NET" -p "127.0.0.1:$PORT:3001" --memory "$MEM_LIMIT" \
  "${ENV_ARGS[@]}" "$TAG" >/dev/null

for _ in $(seq 1 60); do
  curl -fsS "$BASE/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS "$BASE/api/health" >/dev/null || fail "/api/health never answered"
echo "ok   /api/health"

# The app's own checks against a base URL; the container is the API alone (the client is on Vercel).
pnpm smoke "$BASE" --api-only || fail "pnpm smoke failed"

user=$(docker exec "$NAME" id -u)
[ "$user" != 0 ] || fail "process runs as root"
echo "ok   runs as uid $user"

health=$(docker inspect --format '{{.State.Health.Status}}' "$NAME" 2>/dev/null || echo none)
[ "$health" != none ] || fail "the image has no HEALTHCHECK"
[ "$health" != unhealthy ] || fail "the image's HEALTHCHECK reports unhealthy"
echo "ok   HEALTHCHECK is $health"

start=$(date +%s)
docker stop "$NAME" >/dev/null
elapsed=$(($(date +%s) - start))
[ "$elapsed" -lt 5 ] || fail "docker stop took ${elapsed}s; SIGTERM was ignored"
echo "ok   stops on SIGTERM in ${elapsed}s"

echo "PASS"
