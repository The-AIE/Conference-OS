#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Prove that the repository's narrow historical suppressions do not turn the
# hard-fail secret scan into a false green. The planted value is synthetic and
# assembled at runtime so no credential-shaped literal enters git history.
set -euo pipefail

GITLEAKS_BIN="${1:?usage: verify-gitleaks-negative-control.sh <gitleaks-binary>}"
[[ -x "$GITLEAKS_BIN" ]] || {
  echo "gitleaks negative control: binary is not executable: $GITLEAKS_BIN" >&2
  exit 2
}

TEST_REPO="$(mktemp -d)"
REPORT_FILE="$(mktemp)"
cleanup() {
  rm -rf "$TEST_REPO"
  rm -f "$REPORT_FILE"
}
trap cleanup EXIT

cp .gitleaksignore "$TEST_REPO/.gitleaksignore"
{
  printf '%s%s\n' 'ghp_' 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'
} > "$TEST_REPO/planted-credential.txt"

git -C "$TEST_REPO" init -q
git -C "$TEST_REPO" config user.name "gitleaks-negative-control"
git -C "$TEST_REPO" config user.email "gitleaks-negative-control@invalid.example"
git -C "$TEST_REPO" add .
git -C "$TEST_REPO" commit -q -m "test: plant synthetic credential pattern"

if "$GITLEAKS_BIN" detect --source "$TEST_REPO" --redact -v >"$REPORT_FILE" 2>&1; then
  echo "gitleaks negative control: synthetic credential was not detected" >&2
  exit 1
fi

if ! grep -q 'RuleID:.*github-pat' "$REPORT_FILE"; then
  echo "gitleaks negative control: scan failed without the expected GitHub PAT rule" >&2
  sed -n '1,120p' "$REPORT_FILE" >&2
  exit 1
fi

echo "gitleaks negative control: synthetic credential detected as expected"
