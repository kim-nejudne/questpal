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
