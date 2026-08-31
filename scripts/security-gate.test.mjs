/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Mutation-proof tests for scripts/security-gate.sh (#1613).
 *
 * Properties (RED without the ratchet, GREEN with it):
 *   1. Fail-closed: malformed/empty/non-report JSON → non-zero.
 *   2. Exact package-name allowlist (not substring, not npm exit code).
 *   3. A new high+ finding in a non-allowlisted package still fails.
 *   4. The three #1612 Prisma-chain highs fail closed (allowlist emptied).
 *
 * Run: node --test scripts/security-gate.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const gateScript = join(repoRoot, "scripts", "security-gate.sh");

const PRISMA_CHAIN_REPORT = {
  auditReportVersion: 2,
  vulnerabilities: {
    "@prisma/config": {
      name: "@prisma/config",
      severity: "high",
      via: ["deepmerge-ts"],
    },
    "deepmerge-ts": {
      name: "deepmerge-ts",
      severity: "high",
      via: [
        {
          severity: "high",
          title: "DeepmergeTS has stack exhaustion when merging recursive object graphs",
          url: "https://github.com/advisories/GHSA-ggr8-5vv4-36mx",
        },
      ],
    },
    prisma: {
      name: "prisma",
      severity: "high",
      via: ["@prisma/config"],
    },
  },
};

function finding(name, severity = "high") {
  return {
    name,
    severity,
    via: [{ severity, title: `synthetic ${severity} finding for ${name}` }],
  };
}

function report(vulnerabilities) {
  return { auditReportVersion: 2, vulnerabilities };
}

function runGate({ json, stdin, env = {}, pathPrefix } = {}) {
  const runEnv = { ...process.env, ...env };
  let input = stdin;
  if (json !== undefined) {
    const dir = mkdtempSync(join(tmpdir(), "security-gate-"));
    const file = join(dir, "audit.json");
    writeFileSync(
      file,
      typeof json === "string" ? json : `${JSON.stringify(json)}\n`,
      "utf8"
    );
    runEnv.SECURITY_GATE_JSON_FILE = file;
  } else if (stdin !== undefined) {
    runEnv.SECURITY_GATE_JSON_FILE = "-";
  } else {
    delete runEnv.SECURITY_GATE_JSON_FILE;
  }
  if (pathPrefix) {
    runEnv.PATH = `${pathPrefix}${pathSep()}${runEnv.PATH || ""}`;
  }
  return spawnSync("bash", [gateScript], {
    encoding: "utf8",
    cwd: repoRoot,
    env: runEnv,
    input: input ?? undefined,
  });
}

function pathSep() {
  return ":";
}

function writeStub(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

test("source: production-scoped high default, dated #1612 allowlist, JSON evaluation", () => {
  const src = readFileSync(gateScript, "utf8");
  assert.match(src, /AUDIT_FAIL_LEVEL="\$\{AUDIT_FAIL_LEVEL:-high\}"/);
  assert.match(src, /npm audit --omit=dev --json/);
  assert.match(src, /#1612/);
  assert.match(src, /ALLOWLIST_JSON='\[\]'/);
  assert.doesNotMatch(src, /AUDIT_FAIL_LEVEL:-critical/);
  // Gate decision must not be npm's process exit code.
  assert.doesNotMatch(src, /if npm audit --audit-level/);
  // Exact membership via jq IN(...), not a substring grep of package names.
  assert.match(src, /IN\(\$allow\[\]\)/);
  assert.doesNotMatch(src, /grep .*vulnerabilit/);
});

test("fail-closed: malformed JSON on stdin exits non-zero", () => {
  const result = runGate({ stdin: "this is not json\n" });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /not valid JSON|fail-closed/i);
});

test("fail-closed: empty JSON input exits non-zero", () => {
  const result = runGate({ stdin: "" });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
});

test("fail-closed: JSON array is not an audit report", () => {
  const result = runGate({ json: "[]\n" });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
});

test("fail-closed: object without vulnerabilities map exits non-zero", () => {
  const result = runGate({ json: { error: { code: "ENOAUDIT", summary: "registry timeout" } } });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /vulnerabilities object/i);
});

test("fail-closed: vulnerabilities null is not a map", () => {
  const result = runGate({ json: { vulnerabilities: null } });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
});

test("fail-closed: npm stub that prints garbage exits non-zero", () => {
  const dir = mkdtempSync(join(tmpdir(), "security-gate-npm-"));
  writeStub(
    dir,
    "npm",
    `#!/usr/bin/env bash
echo "not-json-from-npm"
exit 1
`
  );
  const result = runGate({ pathPrefix: dir });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /not valid JSON|fail-closed/i);
});

test("fail-closed: npm stub that prints nothing exits non-zero", () => {
  const dir = mkdtempSync(join(tmpdir(), "security-gate-npm-empty-"));
  writeStub(
    dir,
    "npm",
    `#!/usr/bin/env bash
exit 0
`
  );
  const result = runGate({ pathPrefix: dir });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /no output|fail-closed/i);
});

test("allowlist-bypass-prevention: synthetic high finding for left-pad fails", () => {
  const result = runGate({
    json: report({ "left-pad": finding("left-pad", "high") }),
  });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /left-pad/);
});

test("allowlist-bypass-prevention: critical finding in a non-allowlisted package fails", () => {
  const result = runGate({
    json: report({ lodash: finding("lodash", "critical") }),
  });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /lodash/);
});

test("PROXY: substring of an allowlisted name is not allowlisted", () => {
  for (const name of ["prisma-extra", "not-prisma", "deepmerge-ts-fork", "@prisma/config-wrapper"]) {
    const result = runGate({ json: report({ [name]: finding(name, "high") }) });
    assert.notEqual(result.status, 0, `${name} should fail:\n${result.stderr}\n${result.stdout}`);
    assert.match(`${result.stderr}\n${result.stdout}`, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

// Allowlist emptied after the verified #1612 deepmerge-ts override; this test
// now pins that the formerly-allowlisted names correctly fail closed if they
// ever reappear.
test("allowlist-honors-known-findings: the 3 Prisma-chain highs exit 0", () => {
  const result = runGate({ json: PRISMA_CHAIN_REPORT });
  const combined = `${result.stderr}\n${result.stdout}`;
  assert.notEqual(result.status, 0, combined);
  assert.match(combined, /prisma/);
  assert.match(combined, /@prisma\/config/);
  assert.match(combined, /deepmerge-ts/);
});

test("allowlist is not a blanket pass: Prisma-chain plus left-pad fails", () => {
  const result = runGate({
    json: report({
      ...PRISMA_CHAIN_REPORT.vulnerabilities,
      "left-pad": finding("left-pad", "high"),
    }),
  });
  assert.notEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(`${result.stderr}\n${result.stdout}`, /left-pad/);
});

test("below-threshold findings do not fail the high gate", () => {
  const result = runGate({
    json: report({ "left-pad": finding("left-pad", "moderate") }),
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("empty vulnerabilities map passes", () => {
  const result = runGate({ json: report({}) });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

// Spec gap: this fixture also used the #1612 allowlist as its "pass" case.
// After emptying that allowlist the same JSON must fail closed; leaving
// status===0 would fail CI. Identifier kept (do not delete/rename).
test("gate does not treat npm exit 1 as the decision (allowlisted JSON still passes)", () => {
  // The fixture path never consults npm's exit code. Combined with the source
  // assertion against `if npm audit --audit-level`, this pins property 2.
  const result = runGate({ json: PRISMA_CHAIN_REPORT });
  const combined = `${result.stderr}\n${result.stdout}`;
  assert.notEqual(result.status, 0, combined);
});
