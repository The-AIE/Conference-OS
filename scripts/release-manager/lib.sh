#!/usr/bin/env bash
# Shared helpers for release-manager scripts.
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later

set -euo pipefail

REPO="${RELEASE_MANAGER_REPO:-The-AIE/conference-os}"
OWNER="${REPO%%/*}"
NAME="${REPO#*/}"

REQUIRED_CONTEXTS=(
  "quality"
  "DCO"
  "secrets"
  "dependencies"
  "build-e2e-required"
  "review-evidence"
  "Agent quality sensors (spec todo + test integrity)"
)

die() {
  echo "error: $*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"
}

need_cmd gh
need_cmd jq
need_cmd git

confirm_apply() {
  local label="${1:-this change}"
  if [[ "${RELEASE_MANAGER_ASSUME_YES:-}" == "1" ]]; then
    return 0
  fi
  echo ""
  echo "About to APPLY: ${label}"
  echo "Repo: ${REPO}"
  read -r -p "Type 'apply' to continue: " answer
  [[ "${answer}" == "apply" ]] || die "aborted (typed '${answer:-}')"
}

json_contexts() {
  printf '%s\n' "${REQUIRED_CONTEXTS[@]}" | jq -R . | jq -s .
}

protection_payload() {
  local contexts
  contexts="$(json_contexts)"
  jq -n \
    --argjson contexts "${contexts}" \
    '{
      required_status_checks: {
        strict: true,
        contexts: $contexts
      },
      enforce_admins: true,
      required_pull_request_reviews: {
        dismiss_stale_reviews: true,
        require_code_owner_reviews: false,
        required_approving_review_count: 1,
        require_last_push_approval: true
      },
      restrictions: null,
      allow_force_pushes: false,
      allow_deletions: false,
      block_creations: false,
      required_conversation_resolution: true,
      required_linear_history: false,
      allow_fork_syncing: false
    }'
}
