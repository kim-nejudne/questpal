#!/usr/bin/env bash
# Nightly pg_dump of QuestPal's Neon database (spec §13 Backups; DECISIONS 9 and 97).
# Installed as /usr/local/sbin/questpal-backup, run by /etc/cron.d/questpal-backup (README "Backups").
# Reads DATABASE_URL_UNPOOLED, NTFY_TOPIC and BACKUP_REMOTE from /opt/questpal/.env without printing them.
# Keeps 7 gzipped copies in /opt/questpal/backups (root only). With BACKUP_REMOTE set (an rclone
# crypt remote:path in root's rclone.conf, over B2), mirrors those 7 copies there. Alerts on ntfy when a step fails.
set -euo pipefail
dir=/opt/questpal/backups
env=/opt/questpal/.env
# Values may be quoted in .env (compose strips the quotes); strip them here too. Last one wins, as in compose.
val() { awk -v k="$1" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' "$env" | sed -E "s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"; }
# pg_dump can echo the connection string in errors; never let the password reach a log.
redact() { sed -E 's#postgres(ql)?://[^[:space:]"]*#<database-url>#g' >&2; }
alert() {
  local topic
  topic=$(val NTFY_TOPIC)
  [ -n "$topic" ] && curl -fsS -m 10 -H "Title: QuestPal backup failed" -d "$1" "https://ntfy.sh/$topic" >/dev/null || true
}
install -d -m 700 "$dir"
out="$dir/questpal-$(date -u +%F).sql.gz"
url=$(val DATABASE_URL_UNPOOLED)
if [ -n "$url" ] && /usr/lib/postgresql/17/bin/pg_dump --no-owner --no-privileges --dbname="$url" 2> >(redact) | gzip -9 > "$out.tmp"; then
  mv "$out.tmp" "$out"
  printf '%s\n' "$dir"/questpal-*.sql.gz | sort -r | tail -n +8 | xargs -r rm --  # dated names: newest first
else
  rm -f "$out.tmp"
  alert "Nightly pg_dump failed on the droplet."
  exit 1
fi
# Off-site copy. sync, not copy: the remote holds the same 7 copies, so nothing there outlives
# the 7-day promise on /privacy. It runs only after a good dump, so it never mirrors an empty dir.
remote=$(val BACKUP_REMOTE)
[ -n "$remote" ] || exit 0
# /privacy promises an encrypted copy: only an rclone crypt remote (over B2) may receive it.
if [ "$(rclone listremotes --long | awk -v r="${remote%%:*}:" '$1 == r { print $2 }')" != crypt ]; then
  alert "Could not confirm BACKUP_REMOTE is an rclone crypt remote (is rclone installed?); nothing uploaded. The droplet copy is fine."
  exit 1
fi
if ! rclone sync "$dir" "$remote" --include 'questpal-*.sql.gz' --b2-hard-delete --retries 3 --quiet; then
  alert "Nightly backup upload to B2 failed; the droplet copy is fine."
  exit 1
fi
