#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
# Promote a verified main SHA to release and optionally tag.
# Defaults to dry-run. Pass --apply to push.
#
# Usage:
#   ./scripts/release-manager/promote.sh --sha <40hex> --tag vX.Y.Z --summary "..."
#   ./scripts/release-manager/promote.sh --sha <40hex> --tag vX.Y.Z --summary "..." --apply

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

APPLY=0
SHA=""
TAG=""
SUMMARY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --sha) SHA="${2:-}"; shift 2 ;;
    --tag) TAG="${2:-}"; shift 2 ;;
    --summary) SUMMARY="${2:-}"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 --sha <sha> --tag vX.Y.Z --summary \"...\" [--apply]"
      exit 0
      ;;
    *) die "unknown arg: $1" ;;
  esac
done

[[ -n "${SHA}" ]] || die "--sha required"
[[ -n "${TAG}" ]] || die "--tag required (e.g. v0.2.0)"
[[ -n "${SUMMARY}" ]] || die "--summary required"
[[ "${SHA}" =~ ^[0-9a-f]{7,40}$ ]] || die "--sha must be hex"
[[ "${TAG}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--tag must look like vX.Y.Z"

ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT}"
git fetch origin --tags

# Resolve full SHA on origin/main
if ! FULL="$(git rev-parse --verify "${SHA}^{commit}" 2>/dev/null)"; then
  die "cannot resolve commit ${SHA}"
fi
if ! git merge-base --is-ancestor "${FULL}" origin/main 2>/dev/null; then
  # Allow exact main tip aliases
  if [[ "$(git rev-parse origin/main)" != "${FULL}" ]]; then
    die "SHA ${FULL} is not an ancestor of origin/main — refuse promote"
  fi
fi

echo "Promote plan"
echo "  SHA:     ${FULL}"
echo "  tag:     ${TAG}"
echo "  summary: ${SUMMARY}"
echo "  current origin/release: $(git rev-parse origin/release)"
echo "  subject: $(git log -1 --oneline "${FULL}")"
echo ""
echo "Preconditions (confirm manually):"
echo "  [ ] Freeze not active (or emergency override)"
echo "  [ ] Preview/CI green for this SHA"
echo "  [ ] Independent review recorded"
echo "  [ ] Schema checklist if migrations included"
echo "  [ ] Owner/Release Manager sign-off"
echo ""

if [[ "${APPLY}" -ne 1 ]]; then
  echo "Dry-run only. Commands that would run:"
  cat <<EOF
  git checkout release && git pull --ff-only origin release
  git merge --ff-only ${FULL}
  git push origin release
  # wait for Vercel Production READY, smoke critical paths
  git tag -a ${TAG} -m "${TAG} — ${SUMMARY}" ${FULL}
  git push origin ${TAG}
EOF
  exit 0
fi

confirm_apply "fast-forward origin/release to ${FULL} and tag ${TAG}"

git checkout release
git pull --ff-only origin release
git merge --ff-only "${FULL}"
git push origin release

echo "Pushed release. Waiting is manual: confirm Vercel Production READY for ${FULL}."
read -r -p "Type 'tag' after Production is READY and smoked: " answer
[[ "${answer}" == "tag" ]] || die "stopped before tagging (typed '${answer:-}')"

git tag -a "${TAG}" -m "${TAG} — ${SUMMARY}" "${FULL}"
git push origin "${TAG}"

echo "Tagged ${TAG}. release.yml will create the GitHub Release after security-gate."
echo "NEON_API_KEY was not rotated (owner-only)."
