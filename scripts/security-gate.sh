#!/usr/bin/env bash
#
# ConferenceOS release security gate (see docs/RELEASING.md).
#
# HARD-FAILS the release on CRITICAL dependency CVEs. Reports high/moderate
# without blocking (yet): there are pre-existing high findings — including an
# unfixable transitive sharp/libvips CVE — tracked for remediation. Once those
# are cleared, set AUDIT_FAIL_LEVEL=high (or export it in CI) to enforce highs.
#
# CI (.github/workflows/security-gate.yml) additionally runs OSV-Scanner
# (report) and gitleaks (hard-fail on leaked secrets). Run this locally before
# cutting a release.
set -uo pipefail

AUDIT_FAIL_LEVEL="${AUDIT_FAIL_LEVEL:-critical}"

echo "== Dependency audit report (high and above) =="
npm audit --audit-level=high || true

echo ""
echo "== Dependency CVE gate (fail on ${AUDIT_FAIL_LEVEL} and above) =="
if npm audit --audit-level="${AUDIT_FAIL_LEVEL}"; then
  echo "✅ Security gate passed: no ${AUDIT_FAIL_LEVEL}+ dependency CVEs."
else
  echo "❌ Security gate FAILED: ${AUDIT_FAIL_LEVEL}+ dependency CVE(s) present. Resolve before releasing."
  exit 1
fi
