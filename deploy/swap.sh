#!/usr/bin/env bash
# Runs on the droplet as `deploy`, piped over ssh by .github/workflows/deploy.yml:
#   ssh droplet "TAG=<tag> FORCE=<0|1> bash -s" < deploy/swap.sh
# Re-points IMAGE_TAG to questpal:$TAG and gates on health, rolling back if it never answers.
# The `droplet` job swaps to the new tag; `restore` swaps back to the tag that was live (B05).
# The ABORT and "never became healthy" lines are matched by scripts/autopilot.sh; keep them.

set -euo pipefail
cd /opt/questpal

docker image inspect "questpal:$TAG" >/dev/null 2>&1 || {
  echo "ABORT: questpal:$TAG is not on the box. Known tags:"
  docker images questpal --format '  {{.Tag}}  {{.CreatedSince}}'
  exit 1
}

# Every env var the app needs is set (names only; values are never printed).
if [ -f env.example ]; then
  missing=""
  for k in $(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' env.example | grep -viE '#[[:space:]]*optional' | cut -d= -f1); do
    [ "$k" = IMAGE_TAG ] && continue
    # Set by compose.yaml's `environment:` instead.
    grep -qE "^[[:space:]]+$k:" compose.yaml && continue
    v=$(sed -n "s/^$k=//p" .env | tail -1 | tr -d "\"' ")
    [ -n "$v" ] || missing="$missing $k"
  done
  if [ -n "$missing" ]; then
    echo "ABORT: missing env:$missing (set in /opt/questpal/.env); nothing changed."
    exit 1
  fi
fi

live() { ss -Htn state established '( sport = :3010 )' | wc -l; }
if [ "$FORCE" = 1 ]; then
  echo "force: restarting with $(live) live connection(s)"
else
  for i in $(seq 1 20); do
    n=$(live)
    [ "$n" -eq 0 ] && { echo "no live connections"; break; }
    [ "$i" -eq 20 ] && {
      echo "ABORT: $n live connection(s) after 10 min; nothing changed."
      echo "Deploy when the app is idle, or dispatch with force=true."
      exit 1
    }
    echo "  $n live connection(s); waiting ($i/20)"
    sleep 30
  done
fi

PREV="$(sed -n 's/^IMAGE_TAG=//p' .env)"
echo "IMAGE_TAG: ${PREV:-<none>} -> $TAG"

set_tag() {
  if grep -q '^IMAGE_TAG=' .env; then
    sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$1/" .env
  else
    printf 'IMAGE_TAG=%s\n' "$1" >> .env
  fi
  chmod 600 .env
}

wait_healthy() {
  local i h
  for i in $(seq 1 30); do
    h=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3010/api/health || true)
    if [ "$h" = 200 ]; then echo "  healthy after $i attempt(s)"; return 0; fi
    sleep 2
  done
  echo "  not healthy (health=${h:-none})"
  return 1
}

set_tag "$TAG"
docker compose up -d
echo "waiting for questpal:$TAG ..."
if wait_healthy; then
  docker image prune -f >/dev/null
  docker ps --filter name=questpal --format '  {{.Names}}  {{.Image}}  {{.Status}}'
else
  echo "questpal:$TAG never became healthy. Recent logs:"
  docker compose logs --tail 50 app || true
  if [ -n "$PREV" ] && [ "$PREV" != "$TAG" ]; then
    echo "rolling IMAGE_TAG back to $PREV"
    set_tag "$PREV"
    docker compose up -d app
    wait_healthy || echo "WARNING: rollback did not report healthy — inspect the box."
  else
    echo "no prior tag to roll back to (first deploy or same tag)"
  fi
  exit 1
fi
