#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Forward-port a hotfix commit onto main (Release Manager).
# Defaults to dry-run. Pass --apply to cherry-pick and push a branch/PR path.
#
# Usage:
#   ./scripts/release-manager/forward-port.sh --sha <hotfix-sha>
#   ./scripts/release-manager/forward-port.sh --sha <hotfix-sha> --apply

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

APPLY=0
SHA=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --sha) SHA="${2:-}"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 --sha <hotfix-sha> [--apply]"
      exit 0
      ;;
    *) die "unknown arg: $1" ;;
  esac
done

[[ -n "${SHA}" ]] || die "--sha required"

ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT}"
git fetch origin

FULL="$(git rev-parse --verify "${SHA}^{commit}")"
SHORT="$(git rev-parse --short "${FULL}")"
BRANCH="chore/forward-port-${SHORT}"

echo "Forward-port plan"
echo "  commit: ${FULL}"
echo "  $(git log -1 --oneline "${FULL}")"
echo "  branch: ${BRANCH} → PR into main"
echo ""

if [[ "${APPLY}" -ne 1 ]]; then
  echo "Dry-run. Would:"
  echo "  git checkout -b ${BRANCH} origin/main"
  echo "  git cherry-pick ${FULL}"
  echo "  git push -u origin ${BRANCH}"
  echo "  gh pr create --base main --head ${BRANCH} ..."
  exit 0
fi

confirm_apply "cherry-pick ${SHORT} onto a branch from origin/main and push"

git checkout -b "${BRANCH}" origin/main
if ! git cherry-pick "${FULL}"; then
  die "cherry-pick conflicted — resolve manually, then push ${BRANCH}"
fi
git push -u origin "${BRANCH}"

gh pr create --repo "${REPO}" --base main --head "${BRANCH}" \
  --title "chore: forward-port hotfix ${SHORT} to main" \
  --body "Forward-port of production hotfix \`${FULL}\` so it is not lost on the next release cut.

See docs/runbooks/release-manager-protocol.md §6."

echo "Forward-port PR opened."
