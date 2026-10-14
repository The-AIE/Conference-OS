#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Apply branch protection to main + release (Release Manager harden mode).
# Defaults to dry-run. Pass --apply to write.
#
# Does NOT rotate NEON_API_KEY or any secrets.

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

APPLY=0
for arg in "$@"; do
  case "${arg}" in
    --apply) APPLY=1 ;;
    -h|--help)
      echo "Usage: $0 [--apply]"
      echo "  dry-run by default; --apply writes branch protection for main and release"
      exit 0
      ;;
    *) die "unknown arg: ${arg}" ;;
  esac
done

PAYLOAD="$(protection_payload)"
echo "Target policy for branches: main, release"
echo "${PAYLOAD}" | jq .

if [[ "${APPLY}" -ne 1 ]]; then
  echo ""
  echo "Dry-run only. Re-run with --apply to write."
  exit 0
fi

confirm_apply "branch protection on main + release (enforce_admins, reviews, strict checks)"

for branch in main release; do
  echo "Putting protection on ${branch}..."
  # GitHub API: PUT /repos/{owner}/{repo}/branches/{branch}/protection
  # require_last_push_approval may 422 on some plans — retry without it.
  if ! echo "${PAYLOAD}" | gh api \
    --method PUT \
    "repos/${REPO}/branches/${branch}/protection" \
    --input - >/tmp/rm-protect-"${branch}".json 2>/tmp/rm-protect-"${branch}".err; then
    echo "  full payload failed; retrying without require_last_push_approval..."
    jq 'del(.required_pull_request_reviews.require_last_push_approval)' <<<"${PAYLOAD}" | gh api \
      --method PUT \
      "repos/${REPO}/branches/${branch}/protection" \
      --input - >/tmp/rm-protect-"${branch}".json
  fi
  echo "  OK: ${branch}"
  jq '{
    enforce_admins: .enforce_admins.enabled,
    reviews: .required_pull_request_reviews.required_approving_review_count,
    strict: .required_status_checks.strict,
    contexts: .required_status_checks.contexts
  }' /tmp/rm-protect-"${branch}".json
done

echo ""
echo "Done. Re-run audit.sh to verify."
echo "Note: NEON_API_KEY rotation remains owner-only (not performed)."
