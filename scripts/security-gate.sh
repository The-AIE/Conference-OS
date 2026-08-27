#!/usr/bin/env bash
#
# ConferenceOS release security gate (see docs/RELEASING.md).
#
# HARD-FAILS on HIGH+ production-dependency CVEs (`npm audit --omit=dev`).
# Dev-only tooling CVEs (the Lighthouse CI chain: @lhci/cli, puppeteer-core,
# extract-zip, lighthouse, …) are a materially different risk class — they do
# not ship to runtime — and are covered by a separate, lower-urgency cleanup.
# Do not drop `--omit=dev` without a matching decision to gate those too.
#
# Default AUDIT_FAIL_LEVEL=high. A narrow, dated, exact-name allowlist covers
# the three Prisma-chain findings that npm will only "fix" via
# `npm audit fix --force` installing prisma@6.12.0 (isSemVerMajor; for this
# repo that is a *downgrade* from Prisma 7). Tracked in #1612.
# Re-check: 2026-09-16 (day after ATA Launch #1348) or when #1612 closes.
# Stale-entry detection (allowlisting a finding that no longer exists) is out
# of scope for #1613 — the date above makes that gap documented, not silent.
#
# Evaluation is JSON-parsed (`jq`), never "did npm's process exit code happen
# to be zero." Allowlist match is exact package-name equality against the
# parsed JSON's vulnerability keys — not a substring, not a grep of the text
# report. A NEW high+ finding in ANY other package still fails the gate.
#
# Fail-closed: if `npm audit --json` fails to execute, yields empty output, or
# produces bytes that are not an object with a `vulnerabilities` map, the
# gate FAILS. Unparseable input is never treated as "no findings."
#
# Tests inject JSON via SECURITY_GATE_JSON_FILE (path, or "-" for stdin).
# CI (.github/workflows/security-gate.yml) additionally runs OSV-Scanner
# (report) and gitleaks (hard-fail on leaked secrets). Run this locally
# before cutting a release.
set -euo pipefail

AUDIT_FAIL_LEVEL="${AUDIT_FAIL_LEVEL:-high}"

# Exact package-name allowlist (#1612). Keys must match npm audit JSON
# `vulnerabilities` object keys exactly. Re-check 2026-09-16.
#   prisma          — #1612, re-check 2026-09-16
#   @prisma/config  — #1612, re-check 2026-09-16
#   deepmerge-ts    — #1612, re-check 2026-09-16
ALLOWLIST_JSON='["prisma","@prisma/config","deepmerge-ts"]'

fail() {
  echo "❌ Security gate FAILED: $*" >&2
  exit 1
}

if ! command -v jq >/dev/null 2>&1; then
  fail "jq is required to parse npm audit JSON (fail-closed)."
fi

severity_rank() {
  case "${1:-}" in
    critical) echo 4 ;;
    high) echo 3 ;;
    moderate) echo 2 ;;
    low) echo 1 ;;
    *) echo 0 ;;
  esac
}

min_rank="$(severity_rank "${AUDIT_FAIL_LEVEL}")"
if [ "${min_rank}" -eq 0 ]; then
  fail "unknown AUDIT_FAIL_LEVEL '${AUDIT_FAIL_LEVEL}' (fail-closed)."
fi

json_file="$(mktemp "${TMPDIR:-/tmp}/security-gate-json.XXXXXX")"
err_file="$(mktemp "${TMPDIR:-/tmp}/security-gate-err.XXXXXX")"
trap 'rm -f "${json_file}" "${err_file}"' EXIT

if [ -n "${SECURITY_GATE_JSON_FILE:-}" ]; then
  if [ "${SECURITY_GATE_JSON_FILE}" = "-" ]; then
    cat >"${json_file}" || fail "failed to read audit JSON from stdin (fail-closed)."
  else
    [ -f "${SECURITY_GATE_JSON_FILE}" ] || fail "audit JSON file not found: ${SECURITY_GATE_JSON_FILE} (fail-closed)."
    cat "${SECURITY_GATE_JSON_FILE}" >"${json_file}" || fail "failed to read ${SECURITY_GATE_JSON_FILE} (fail-closed)."
  fi
else
  echo "== Dependency audit (production deps, ${AUDIT_FAIL_LEVEL}+) =="
  set +e
  npm audit --omit=dev --json >"${json_file}" 2>"${err_file}"
  npm_rc=$?
  set -e
  # npm audit exits 1 when findings exist; that is not an evaluation failure.
  # Empty/non-JSON output is. Exit codes other than 0/1 with no parseable
  # report are also a failure — handled by the JSON checks below.
  if [ ! -s "${json_file}" ]; then
    if [ -s "${err_file}" ]; then
      cat "${err_file}" >&2
    fi
    fail "npm audit --omit=dev --json produced no output (exit ${npm_rc}); cannot evaluate (fail-closed)."
  fi
fi

# Valid JSON object is required. Arrays, strings, empty input, and npm's
# {"error":...} payloads without a vulnerabilities map all fail closed.
if ! jq -e 'type == "object"' "${json_file}" >/dev/null 2>&1; then
  fail "npm audit output is not valid JSON (fail-closed)."
fi

if ! jq -e 'has("vulnerabilities") and (.vulnerabilities | type == "object")' "${json_file}" >/dev/null 2>&1; then
  fail "npm audit JSON is missing a vulnerabilities object (fail-closed)."
fi

classified="$(jq -c --argjson allow "${ALLOWLIST_JSON}" --argjson min "${min_rank}" '
  def rank(s):
    if s == "critical" then 4
    elif s == "high" then 3
    elif s == "moderate" then 2
    elif s == "low" then 1
    else 0 end;
  [
    .vulnerabilities
    | to_entries[]
    | select(rank(.value.severity) >= $min)
    | .key
  ] as $findings
  | {
      findings: $findings,
      allowed: [$findings[] | select(IN($allow[]))],
      blocked: [$findings[] | select(IN($allow[]) | not)]
    }
' "${json_file}")" || fail "failed to classify audit findings (fail-closed)."

echo ""
echo "== Dependency CVE gate (fail on ${AUDIT_FAIL_LEVEL}+; production deps; exact-name allowlist #1612) =="

allowed_count="$(printf '%s' "${classified}" | jq -r '.allowed | length')"
blocked_count="$(printf '%s' "${classified}" | jq -r '.blocked | length')"

if [ "${allowed_count}" -gt 0 ]; then
  echo "Allowlisted ${AUDIT_FAIL_LEVEL}+ findings (tracked #1612, re-check 2026-09-16):"
  printf '%s' "${classified}" | jq -r '.allowed[] | "  - \(.)"'
fi

if [ "${blocked_count}" -gt 0 ]; then
  echo "Non-allowlisted ${AUDIT_FAIL_LEVEL}+ findings:"
  printf '%s' "${classified}" | jq -r '.blocked[] | "  - \(.)"'
  fail "${blocked_count} non-allowlisted ${AUDIT_FAIL_LEVEL}+ production-dependency CVE(s). Resolve before merging; do not broaden the #1612 allowlist."
fi

echo "✅ Security gate passed: no non-allowlisted ${AUDIT_FAIL_LEVEL}+ production-dependency CVEs (${allowed_count} allowlisted under #1612)."
exit 0
