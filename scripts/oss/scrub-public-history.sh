#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Scrub known leaked credentials from the history that will be published as
# the public ConferenceOS repo (#2231 option B: push the cleaned main, full
# history, to a NEW repo). Never run this against the private repo or its
# remote: it rewrites every commit SHA.
#
# Removes: a live Eventbrite x-rate-limit header (OAuth token + app key)
# committed in #1227 and quoted in a .gitleaksignore comment. The rules in
# public-history-replacements.txt are patterns, so no secret is stored here.
#
# Usage: scripts/oss/scrub-public-history.sh <path-to-fresh-main-only-clone>
set -euo pipefail

clone="${1:?usage: scrub-public-history.sh <path-to-fresh-main-only-clone>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
rules="$here/public-history-replacements.txt"

command -v git-filter-repo >/dev/null || { echo "git-filter-repo is required (brew install git-filter-repo)" >&2; exit 1; }
cd "$clone"
if git remote get-url origin >/dev/null 2>&1; then
  echo "Refusing: $clone still has an 'origin' remote. Use a fresh clone and add the public remote after scrubbing." >&2
  exit 1
fi

git filter-repo --replace-text "$rules" --force

# Any 20-char token / 18-char key header left that is not the placeholder is a failure.
left=$(git log --all --format=%H -G 'token:[A-Z0-9]{20} [0-9]+/[0-9]+ reset=|key:[A-Z0-9]{18} [0-9]+/[0-9]+ reset=' \
  | while read -r c; do git show "$c" | grep -E 'token:[A-Z0-9]{20} [0-9]+/[0-9]+ reset=|key:[A-Z0-9]{18} [0-9]+/[0-9]+ reset=' \
  | grep -vE 'token:EXAMPLETOKEN0000000A|key:EXAMPLEKEY00000000' || true; done | wc -l | tr -d ' ')
if [ "$left" != "0" ]; then
  echo "FAIL: $left unscrubbed rate-limit header line(s) remain in history." >&2
  exit 1
fi
echo "OK: history scrubbed. Run 'gitleaks git . --log-opts=--all' before pushing."
