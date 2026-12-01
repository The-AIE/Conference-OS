#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

# #1846 lane B2: rendered-document parity of the no-row homepage against the
# branch's merge base with origin/main. The only allowed DOM change is the
# removal of the bare wrapper <div> around blocks 2–7b, and this script EXITS 1
# unless the normalised diff is exactly that.
#
# Normalisation (norm) strips what legitimately differs per build/process —
# <script> bodies (RSC flight payload), nonces, <link> tags, hashed asset
# paths, buildId — and puts one tag per line so the diff is DOM-shaped.
#
# PARITY_COMPARE_ONLY=1 skips the builds and re-compares the existing
# snapshots (used to mutation-test the gate itself).
# PARITY_EXPECT=identical requires no normalised DOM delta. The default remains
# the historical one-wrapper-removal proof used by #1846.
#
# Uncommitted lane work is restored onto HEAD before the LANE snapshot so
# this script still compares the working tree when the lane is not committed.
#
# Prerequisite: with DATABASE_URL unset Prisma targets a local Postgres
# database named after the current user; an empty migrated one must exist.

PARENT_SNAP=${PARENT_SNAP:-/tmp/home-parent.html}
LANE_SNAP=${LANE_SNAP:-/tmp/home-lane.html}

norm() {
  perl -0pe '
    s#<script\b[^>]*>.*?</script>##gs;
    s#<script\b[^>]*/>##g;
    s#\snonce="[^"]*"##g;
    s#<link\b[^>]*>##g;
    s#/_next/static/[^"]*#/_next/static/X#g;
    s#"buildId":"[^"]*"#"buildId":"X"#g;
    s#<#\n<#g;
  ' "$1"
}

compare() {
  for f in "$PARENT_SNAP" "$LANE_SNAP"; do
    [ -s "$f" ] || { echo "empty snapshot $f"; exit 1; }
    for m in 'id="events"' 'id="subscribe"' 'aria-label="Site directory"'; do
      grep -q "$m" "$f" || { echo "MISSING $m in $f"; exit 1; }
    done
  done
  diff <(norm "$PARENT_SNAP") <(norm "$LANE_SNAP") > /tmp/home.diff || true
  echo "normalised diff lines: $(wc -l < /tmp/home.diff)"
  cat /tmp/home.diff
  if [ "${PARITY_EXPECT:-wrapper-removal}" = identical ]; then
    if [ -s /tmp/home.diff ]; then
      echo "PARITY FAIL: expected identical normalised output"
      exit 1
    fi
    echo "PARITY OK: normalised output is identical"
    return
  fi
  if [ "${PARITY_EXPECT:-wrapper-removal}" != wrapper-removal ]; then
    echo "PARITY FAIL: unknown PARITY_EXPECT value"
    exit 1
  fi
  # Gate: the changed lines, in order and counted (no dedupe), must be exactly
  # one removed "<div>" followed by one removed "</div>" — a second bare wrapper
  # removal, an added line, or any other change fails.
  changed=$(grep -E '^[<>]' /tmp/home.diff || true)
  expected=$(printf '< <div>\n< </div>')
  if [ "$changed" != "$expected" ]; then
    echo "PARITY FAIL: changed lines are not exactly one wrapper <div> removal"
    echo "changed-line count: $(printf '%s\n' "$changed" | grep -c . || true)"
    exit 1
  fi
  echo "PARITY OK: only the wrapper <div> removal"
}

if [ "${PARITY_COMPARE_ONLY:-0}" = 1 ]; then
  compare
  exit 0
fi

cd "$(git rev-parse --show-toplevel)"

# Disposable harness keys persist through both builds and server starts; never print them.
SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32)
NEXTAUTH_SECRET=$(openssl rand -base64 32)
export SECRETS_ENCRYPTION_KEY NEXTAUTH_SECRET

CURRENT_REF=$(git symbolic-ref --short -q HEAD || git rev-parse HEAD)
PARENT=${PARENT_REF:-$(git merge-base HEAD origin/main)}
LANE=$(git rev-parse HEAD)

STASHED=0
restore() {
  git checkout -q "$CURRENT_REF" 2>/dev/null || true
  if [ "${STASHED}" = 1 ]; then
    git stash pop || true
    STASHED=0
  fi
}
trap restore EXIT

snap() {
  git checkout -q "$1"
  env -u DATABASE_URL npm run build
  # util-linux setsid is optional; env preserves the direct child launch on macOS.
  local launcher=env
  if command -v setsid >/dev/null 2>&1; then launcher=setsid; fi
  "$launcher" env -u DATABASE_URL node node_modules/next/dist/bin/next start -p "$3" &
  PID=$!
  for i in $(seq 1 60); do
    curl -sf -o /dev/null "http://localhost:$3/" && break
    sleep 0.5
  done
  code=$(curl -s -o "$2" -w '%{http_code}' "http://localhost:$3/" || true)
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
  [ "$code" = "200" ] || { echo "HTTP $code for $1"; exit 1; }
  [ -s "$2" ] || { echo "empty snapshot for $1"; exit 1; }
}

if ! git diff --quiet || ! git diff --cached --quiet; then
  git stash -u && STASHED=1
fi

snap "$PARENT" "$PARENT_SNAP" 3131

git checkout -q "$LANE"
if [ "$STASHED" = 1 ]; then
  git stash pop
  STASHED=0
fi
snap "$LANE" "$LANE_SNAP" 3132

git checkout -q "$CURRENT_REF"

compare
