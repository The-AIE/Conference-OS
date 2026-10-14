#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Release Manager — read-only delivery control + prod delta audit.
# Does NOT rotate secrets. Does NOT mutate repo settings.
#
# Usage: ./scripts/release-manager/audit.sh

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT}"

echo "=============================================="
echo " Release Manager audit — ${REPO}"
echo " $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "=============================================="
echo ""

git fetch origin --tags --quiet 2>/dev/null || git fetch origin --tags

PROD_TAG="$(git describe --tags --abbrev=0 origin/release 2>/dev/null || echo none)"
RELEASE_SHA="$(git rev-parse --short origin/release 2>/dev/null || echo missing)"
RELEASE_FULL="$(git rev-parse origin/release 2>/dev/null || echo missing)"
MAIN_SHA="$(git rev-parse --short origin/main 2>/dev/null || echo missing)"
MAIN_FULL="$(git rev-parse origin/main 2>/dev/null || echo missing)"
AHEAD="$(git rev-list --count origin/release..origin/main 2>/dev/null || echo 0)"

echo "## Branch tips"
echo "  prod tag:     ${PROD_TAG}"
echo "  origin/release: ${RELEASE_SHA} (${RELEASE_FULL})"
echo "  origin/main:    ${MAIN_SHA} (${MAIN_FULL})"
echo "  main ahead of release: ${AHEAD} commit(s)"
echo ""

echo "## Commits on main not on release (top 25)"
git log origin/release..origin/main --oneline 2>/dev/null | head -25 || echo "  (none or missing refs)"
echo ""

audit_branch_protection() {
  local branch="$1"
  echo "## Branch protection: ${branch}"
  local body
  if ! body="$(gh api "repos/${REPO}/branches/${branch}/protection" 2>/dev/null)"; then
    echo "  STATUS: NOT PROTECTED"
    echo ""
    return 1
  fi

  local enforce strict reviews force delete
  enforce="$(echo "${body}" | jq -r '.enforce_admins.enabled // false')"
  strict="$(echo "${body}" | jq -r '.required_status_checks.strict // false')"
  reviews="$(echo "${body}" | jq -r '.required_pull_request_reviews.required_approving_review_count // 0')"
  force="$(echo "${body}" | jq -r '.allow_force_pushes.enabled // false')"
  delete="$(echo "${body}" | jq -r '.allow_deletions.enabled // false')"
  local contexts
  contexts="$(echo "${body}" | jq -r '.required_status_checks.contexts // [] | join(", ")')"

  echo "  enforce_admins:     ${enforce}"
  echo "  required reviews:   ${reviews}"
  echo "  status strict:      ${strict}"
  echo "  allow_force_pushes: ${force}"
  echo "  allow_deletions:    ${delete}"
  echo "  required contexts:  ${contexts:-"(none)"}"

  local ok=0
  [[ "${enforce}" == "true" ]] || { echo "  FAIL: enforce_admins should be true"; ok=1; }
  [[ "${reviews}" -ge 1 ]] || { echo "  FAIL: need ≥1 required approving review"; ok=1; }
  [[ "${strict}" == "true" ]] || { echo "  FAIL: required_status_checks.strict should be true"; ok=1; }
  [[ "${force}" == "false" ]] || { echo "  FAIL: force pushes must be disabled"; ok=1; }
  [[ "${delete}" == "false" ]] || { echo "  FAIL: branch deletion must be disabled"; ok=1; }

  # Check required contexts present
  local missing=()
  for ctx in "${REQUIRED_CONTEXTS[@]}"; do
    if ! echo "${body}" | jq -e --arg c "${ctx}" '.required_status_checks.contexts // [] | index($c) != null' >/dev/null 2>&1; then
      missing+=("${ctx}")
    fi
  done
  if ((${#missing[@]} > 0)); then
    echo "  FAIL: missing required contexts: ${missing[*]}"
    ok=1
  fi

  if [[ "${ok}" -eq 0 ]]; then
    echo "  STATUS: OK"
  else
    echo "  STATUS: DRIFT — run apply-branch-protection.sh --apply"
  fi
  echo ""
  return "${ok}"
}

main_ok=0
release_ok=0
audit_branch_protection main || main_ok=1
audit_branch_protection release || release_ok=1

echo "## GitHub environment: Production"
env_body="$(gh api "repos/${REPO}/environments/Production" 2>/dev/null || true)"
if [[ -z "${env_body}" ]]; then
  echo "  STATUS: missing or inaccessible"
else
  bypass="$(echo "${env_body}" | jq -r '.can_admins_bypass // true')"
  rules="$(echo "${env_body}" | jq -r '.protection_rules | length')"
  echo "  can_admins_bypass: ${bypass}"
  echo "  protection_rules:  ${rules}"
  echo "${env_body}" | jq -r '
    .protection_rules[]?
    | if .type == "required_reviewers" then
        "  reviewers: " + ((.reviewers // []) | map(.reviewer.login // .reviewer.name // .id) | join(", "))
      elif .type == "wait_timer" then
        "  wait_timer: \(.wait_timer // 0)m"
      elif .type == "branch_policy" then
        "  branch_policy: present"
      else
        "  rule: \(.type)"
      end
  ' 2>/dev/null || true
  if [[ "${rules}" -eq 0 ]]; then
    echo "  STATUS: DRIFT — no protection rules (run apply-production-env.sh --apply)"
  elif [[ "${bypass}" == "true" ]]; then
    echo "  STATUS: PARTIAL — rules present but admins can bypass"
  else
    echo "  STATUS: OK"
  fi
fi
echo ""

echo "## Open PRs into main/release (sample)"
gh pr list --repo "${REPO}" --base main --state open --limit 10 \
  --json number,title,mergeable,statusCheckRollup \
  --jq '.[] | "#\(.number) mergeable=\(.mergeable) \(.title)"' 2>/dev/null || echo "  (gh pr list failed)"
echo ""

echo "## Hard blocks (Release Manager)"
echo "  NEVER rotate NEON_API_KEY (owner-only)."
echo "  NEVER force-push main/release."
echo "  NEVER promote during freeze without hotfix discipline."
echo ""

echo "## Summary"
if [[ "${main_ok}" -eq 0 && "${release_ok}" -eq 0 ]]; then
  echo "  Branch protection: PASS"
else
  echo "  Branch protection: NEEDS HARDEN"
fi
echo "  Next: see docs/runbooks/release-manager-protocol.md"
echo ""
