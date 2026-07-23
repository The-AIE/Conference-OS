#!/usr/bin/env bash
# Point this clone's core.hooksPath at the repo-managed .githooks directory.
# Safe to re-run; no-ops outside a git working tree (e.g. some install paths).
set -euo pipefail

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "setup-hooks: not inside a git work tree; skipping" >&2
  exit 0
fi

git config core.hooksPath .githooks
echo "setup-hooks: core.hooksPath set to .githooks"
