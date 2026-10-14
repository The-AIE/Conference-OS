#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Create a hotfix branch from a production tag (Release Manager).
#
# Usage:
#   ./scripts/release-manager/hotfix-prep.sh --from-tag v0.1.0 --next v0.1.1

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

FROM_TAG=""
NEXT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from-tag) FROM_TAG="${2:-}"; shift 2 ;;
    --next) NEXT="${2:-}"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 --from-tag vX.Y.Z --next vX.Y.Z+1"
      exit 0
      ;;
    *) die "unknown arg: $1" ;;
  esac
done

[[ -n "${FROM_TAG}" ]] || die "--from-tag required"
[[ -n "${NEXT}" ]] || die "--next required"

ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT}"
git fetch origin --tags

git rev-parse --verify "${FROM_TAG}^{commit}" >/dev/null || die "unknown tag ${FROM_TAG}"

BRANCH="hotfix/${NEXT}"
if git show-ref --verify --quiet "refs/heads/${BRANCH}"; then
  die "branch ${BRANCH} already exists"
fi

git checkout -b "${BRANCH}" "${FROM_TAG}"
echo "Created ${BRANCH} from ${FROM_TAG}"
echo "Next:"
echo "  1. Implement the smallest safe fix (Tier C still needs independent review)"
echo "  2. Green gate + open PR into release"
echo "  3. Merge, tag ${NEXT}, push tag"
echo "  4. Forward-port to main: ./scripts/release-manager/forward-port.sh --sha <hotfix-sha>"
echo ""
echo "NEON_API_KEY rotation is out of scope for hotfixes."
