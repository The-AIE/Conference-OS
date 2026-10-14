#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Point this clone's core.hooksPath at the repo-managed .githooks directory.
# Safe to re-run; no-ops outside a git working tree (e.g. some install paths).
# Part of #587: make missing Signed-off-by trailers impossible locally, not
# merely detectable in CI.
set -euo pipefail

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "setup-hooks: not inside a git work tree; skipping" >&2
  exit 0
fi

root="$(git rev-parse --show-toplevel)"
hooks_dir="${root}/.githooks"

if [[ ! -d "$hooks_dir" ]]; then
  echo "setup-hooks: ${hooks_dir} missing; skipping" >&2
  exit 0
fi

# Ensure hooks stay executable after checkout on filesystems that drop +x.
chmod +x "${hooks_dir}"/* 2>/dev/null || true

git config core.hooksPath .githooks
echo "setup-hooks: core.hooksPath set to .githooks"
