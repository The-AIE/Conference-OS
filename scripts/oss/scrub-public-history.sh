#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Scrub the history that will be published as the public ConferenceOS repo
# (#2231 option B: push the cleaned main, full history, to a NEW repo). Never
# run this against the private repo or its remote: it rewrites every commit SHA.
#
# Removes, in one git filter-repo pass:
#   - an Eventbrite x-rate-limit header (OAuth token + app key) committed in
#     #1227 and quoted in a .gitleaksignore comment. The token is revoked: it
#     authenticated in August 2026 and Eventbrite rejected it as INVALID_AUTH
#     on 2026-11-04. It is still replaced so the published history never
#     carries it. The rules in public-history-replacements.txt are patterns,
#     so no secret is stored here.
#   - every path in public-history-paths.txt, from every commit (#2238): private
#     event planning, real attendee and speaker data, photos of real people,
#     third-party logos.
#   - earlier versions of the live files in public-history-superseded-paths.txt
#     that held real data before they became fixtures.
#   - the sponsor levels, prices, slot counts, add-on inventory and booth floor
#     that one sponsorship commit message listed. The rules in
#     public-history-message-replacements.txt match the shape of those lines,
#     not their values, so this repository never contains the numbers.
# public-history-plan.mjs refuses to start while a listed path is still
# tracked, an earlier version of a superseded file is live elsewhere, or a
# stripped file's content survives under another path; afterwards it checks
# that nothing listed survives and that HEAD's tree is byte-identical.
# Finally .gitleaksignore is remapped to the new commit ids.
#
# Usage: scripts/oss/scrub-public-history.sh <path-to-fresh-main-only-clone>
set -euo pipefail

clone="${1:?usage: scrub-public-history.sh <path-to-fresh-main-only-clone>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
rules="$here/public-history-replacements.txt"
message_rules="$here/public-history-message-replacements.txt"
plan="$here/public-history-plan.mjs"

clone="$(cd "$clone" && pwd)"
if [ -n "$(git -C "$clone" remote)" ]; then
  echo "Refusing: $clone has a remote ($(git -C "$clone" remote | tr '\n' ' ')). Use a fresh clone and add the public remote after scrubbing." >&2
  exit 1
fi
# filter-repo --force resets the worktree when it finishes, which would discard
# uncommitted edits, and the plan check below only reads HEAD. A status that
# cannot be read is not a clean status, and status does not report edits to
# files flagged assume-unchanged or skip-worktree, so refuse those too.
if ! status="$(git -C "$clone" status --porcelain --untracked-files=normal)"; then
  echo "Refusing: cannot read the status of $clone." >&2
  exit 1
fi
if [ -n "$status" ]; then
  echo "Refusing: $clone has uncommitted changes; the rewrite would discard them. Use a fresh clone." >&2
  exit 1
fi
if ! index_flags="$(git -C "$clone" ls-files -v)"; then
  echo "Refusing: cannot read the index of $clone." >&2
  exit 1
fi
if grep -qE '^([a-z]|S) ' <<<"$index_flags"; then
  echo "Refusing: $clone has files flagged assume-unchanged or skip-worktree, which git status does not check. Use a fresh clone." >&2
  exit 1
fi
command -v git-filter-repo >/dev/null || { echo "git-filter-repo is required (brew install git-filter-repo)" >&2; exit 1; }
command -v node >/dev/null || { echo "node is required" >&2; exit 1; }

node "$plan" check "$clone"
# The rewrite must not change what HEAD contains: every listed path is gone
# from HEAD already, and superseded files keep their current version.
before_tree="$(git -C "$clone" rev-parse 'HEAD^{tree}')"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
node "$plan" paths > "$work/paths.txt"
node "$plan" blobs "$clone" > "$work/blobs.txt"
echo "Stripping $(wc -l < "$work/paths.txt" | tr -d ' ') path(s) and $(wc -l < "$work/blobs.txt" | tr -d ' ') superseded blob(s)."

cd "$clone"
git filter-repo \
  --replace-text "$rules" \
  --replace-message "$message_rules" \
  --invert-paths --paths-from-file "$work/paths.txt" \
  --strip-blobs-with-ids "$work/blobs.txt" \
  --force

# Any 20-char token / 18-char key header left that is not the placeholder is a failure.
left=$(git log --all --format=%H -G 'token:[A-Z0-9]{20} [0-9]+/[0-9]+ reset=|key:[A-Z0-9]{18} [0-9]+/[0-9]+ reset=' \
  | while read -r c; do git show "$c" | grep -E 'token:[A-Z0-9]{20} [0-9]+/[0-9]+ reset=|key:[A-Z0-9]{18} [0-9]+/[0-9]+ reset=' \
  | grep -vE 'token:EXAMPLETOKEN0000000A|key:EXAMPLEKEY00000000' || true; done | wc -l | tr -d ' ')
if [ "$left" != "0" ]; then
  echo "FAIL: $left unscrubbed rate-limit header line(s) remain in history." >&2
  exit 1
fi

# No commit message may still pair a sponsor price with a slot count
# ("$12k x3"), or list add-on inventory or the booth floor by number.
left_messages=$(git log --all --format=%B \
  | grep -cE '\$[0-9.]+[kK] x[0-9]+|Workshop Track x[0-9]+,|[0-9]+ x 20x10 \+ [0-9]+ x 10x10' || true)
if [ "$left_messages" != "0" ]; then
  echo "FAIL: $left_messages commit message line(s) still list sponsorship prices or inventory." >&2
  exit 1
fi

node "$plan" verify "$clone" "$before_tree"

# .gitleaksignore fingerprints name commit ids, which the rewrite changed.
# Remap them through filter-repo's commit-map so the full-history secret scan
# keeps its reviewed allowlist, and drop entries for pruned commits or
# stripped paths. Committed on top, signed off by whoever runs this.
node "$plan" remap-gitleaksignore "$clone"
if ! git diff --quiet -- .gitleaksignore; then
  git add .gitleaksignore
  git commit -q -s -m "chore(oss): remap .gitleaksignore fingerprints to the published history" \
    -m "The public history was rewritten from the private repository (#2238), which changed every commit id. Fingerprints are remapped through git filter-repo's commit-map; entries for pruned commits or stripped paths are dropped."
fi
echo "OK: history scrubbed. Run 'gitleaks git . --log-opts=--all' before pushing."
