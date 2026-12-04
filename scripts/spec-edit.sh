#!/usr/bin/env bash
# Applies a change to docs/spec.md that Claude proposed. Sessions can't edit the spec; instead they
# write the whole new spec to .claude/spec-edits/<name>.md, behind a first line naming the spec
# blob it started from, and give Kim this command:
#
#   scripts/spec-edit.sh .claude/spec-edits/<name>.md "docs: spec: <what changed>"
#
# It merges the proposal into the current spec (so spec commits made since it was written are
# kept), shows the diff, asks, then commits only docs/spec.md and deletes the proposal.
# It needs a terminal, and it refuses while an autopilot run is going (the push guard would refuse
# that run's push).
# Written by the bootstrap-autopilot skill for QuestPal.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

die() {
  echo "spec-edit: $*" >&2
  exit 1
}

(($# == 2)) || die 'usage: scripts/spec-edit.sh <proposal.md> "<commit message>"'
proposal=$1 msg=$2
[[ -f $proposal ]] || die "no such file: $proposal"
[[ -t 0 ]] || die 'run it in a terminal: it asks before committing'

lock=${XDG_CACHE_HOME:-$HOME/.cache}/questpal-autopilot/lock
if [[ -e $lock ]]; then
  exec 9<"$lock"
  flock -n 9 || die 'an autopilot run is going; apply this after it ends'
fi
git diff --quiet HEAD -- docs/spec.md || die 'docs/spec.md has uncommitted changes; commit or discard them first'

base=$(sed -nE '1s/^<!-- spec-edit base ([0-9a-f]{40,64}) -->$/\1/p' "$proposal")
[[ -n $base ]] || die "$proposal must start with <!-- spec-edit base <blob> -->"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git cat-file blob "$base" >"$tmp/base" 2>/dev/null || die "unknown base blob $base"
tail -n +2 -- "$proposal" >"$tmp/new"
cp -- docs/spec.md "$tmp/merged"
git merge-file -q "$tmp/merged" "$tmp/base" "$tmp/new" ||
  die 'the proposal conflicts with spec changes made since it was written; ask Claude to redo it'

if cmp -s docs/spec.md "$tmp/merged"; then
  rm -- "$proposal"
  echo 'No change to docs/spec.md; proposal removed.'
  exit 0
fi
git diff --no-index --color=auto -- docs/spec.md "$tmp/merged" || true
read -rp 'Commit this to docs/spec.md? [y/N] ' answer
[[ $answer == [yY]* ]] || die 'not applied'
cp -- "$tmp/merged" docs/spec.md
git commit -q -m "$msg" -- docs/spec.md
rm -- "$proposal"
git --no-pager log -1 --oneline
