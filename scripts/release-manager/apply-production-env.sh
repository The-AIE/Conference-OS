#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Configure GitHub environment "Production" with required reviewers.
# Defaults to dry-run. Pass --apply to write.
#
# Does NOT rotate NEON_API_KEY or any secrets.
# Does NOT change Vercel Production Branch (must remain `release`).

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

APPLY=0
REVIEWER_LOGIN="${RELEASE_MANAGER_REVIEWER:-mrhinkle}"
for arg in "$@"; do
  case "${arg}" in
    --apply) APPLY=1 ;;
    --reviewer=*) REVIEWER_LOGIN="${arg#*=}" ;;
    -h|--help)
      echo "Usage: $0 [--apply] [--reviewer=login]"
      echo "  Configures GitHub environment 'Production' with required reviewers"
      exit 0
      ;;
    *) die "unknown arg: ${arg}" ;;
  esac
done

echo "Resolving reviewer user id for @${REVIEWER_LOGIN}..."
REVIEWER_ID="$(gh api "users/${REVIEWER_LOGIN}" --jq .id)"
[[ -n "${REVIEWER_ID}" ]] || die "could not resolve user ${REVIEWER_LOGIN}"

# GitHub Environments API (PUT replaces protection rules).
# https://docs.github.com/en/rest/deployments/environments
PAYLOAD="$(jq -n \
  --argjson rid "${REVIEWER_ID}" \
  '{
    wait_timer: 0,
    prevent_self_review: false,
    reviewers: [ { type: "User", id: $rid } ],
    deployment_branch_policy: {
      protected_branches: true,
      custom_branch_policies: false
    }
  }')"

echo "Target environment: Production"
echo "Reviewer: @${REVIEWER_LOGIN} (id ${REVIEWER_ID})"
echo "${PAYLOAD}" | jq .

if [[ "${APPLY}" -ne 1 ]]; then
  echo ""
  echo "Dry-run only. Re-run with --apply to write."
  exit 0
fi

confirm_apply "GitHub environment Production required reviewers + protected branch policy"

# Note: can_admins_bypass is not always settable via this endpoint on all plans.
gh api --method PUT \
  "repos/${REPO}/environments/Production" \
  --input - <<<"${PAYLOAD}" \
  | jq '{name, protection_rules: [.protection_rules[]?.type], deployment_branch_policy}'

echo ""
echo "Done. Re-run audit.sh to verify."
echo "Vercel Production Branch must stay: release (change only with owner issue)."
echo "NEON_API_KEY rotation remains owner-only (not performed)."
