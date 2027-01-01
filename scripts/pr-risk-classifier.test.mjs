/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { classifyPullRequestRisk, verifyRiskPaths } from "./pr-risk-classifier.mjs";

test("classifies ordinary application and documentation paths as routine", () => {
  assert.deepEqual(
    classifyPullRequestRisk(["src/app/page.tsx", "docs/README.md"]),
    {
      risk: "routine",
      schema: false,
      tierC: false,
      majorBump: false,
      ownerGated: false,
      tierCReason: null,
      tierCSensitive: false,
      ownerRequired: false,
      delegated: false,
      schemaFiles: [],
      tierCFiles: [],
      tierCSensitiveFiles: [],
      tierCDelegatedFiles: [],
      ownerMergeFiles: [],
      gateLabels: [],
    }
  );
});

test("classifies authentication and security paths as Tier C", () => {
  const result = classifyPullRequestRisk([
    "src/lib/api-auth.ts",
    "src/lib/partner-auth.ts",
    "src/lib/api-key-verification.ts",
    "src/lib/stripe.ts",
    "src/app/api/checkout/route.ts",
    ".github/workflows/security-gate.yml",
    ".github/workflows/dependabot-risk-triage.yml",
    ".github/workflows/pr-risk-triage.yml",
  ]);

  assert.equal(result.risk, "tier-c");
  assert.equal(result.schema, false);
  assert.equal(result.ownerGated, true);
  assert.deepEqual(result.tierCFiles, [
    "src/lib/api-auth.ts",
    "src/lib/partner-auth.ts",
    "src/lib/api-key-verification.ts",
    "src/lib/stripe.ts",
    "src/app/api/checkout/route.ts",
    ".github/workflows/security-gate.yml",
    ".github/workflows/dependabot-risk-triage.yml",
    ".github/workflows/pr-risk-triage.yml",
  ]);
});

test("PR owner-gate metadata classifies otherwise routine files as Tier C", () => {
  const result = classifyPullRequestRisk(["docs/README.md"], {
    prLabels: [{ name: "owner-gate-tierc" }, { name: "risk" }],
  });

  assert.equal(result.risk, "tier-c");
  assert.equal(result.tierC, true);
  assert.deepEqual(result.tierCFiles, []);
  assert.deepEqual(result.gateLabels, ["owner-gate-tierc"]);
});

test("linked issue owner-gate metadata classifies otherwise routine files as Tier C", () => {
  const result = classifyPullRequestRisk(["tests/unit/example.test.ts"], {
    linkedIssueLabels: ["risk", "OWNER-GATE-TIERC"],
  });

  assert.equal(result.risk, "tier-c");
  assert.equal(result.tierC, true);
  assert.deepEqual(result.gateLabels, ["owner-gate-tierc"]);
});

test("owner-gate-schema metadata takes precedence over Tier C", () => {
  const result = classifyPullRequestRisk(["src/app/page.tsx"], {
    prLabels: ["owner-gate-tierc"],
    linkedIssueLabels: ["owner-gate-schema"],
  });

  assert.equal(result.risk, "schema");
  assert.equal(result.schema, true);
  assert.equal(result.tierC, true);
  assert.equal(result.ownerGated, true);
});

test("major dependency label is a distinct owner-gated classification", () => {
  const result = classifyPullRequestRisk(["package-lock.json"], {
    prLabels: ["routine", "owner-gate-major-bump"],
  });

  assert.equal(result.risk, "major-bump");
  assert.equal(result.schema, false);
  assert.equal(result.tierC, false);
  assert.equal(result.majorBump, true);
  assert.equal(result.ownerGated, true);
  assert.deepEqual(result.gateLabels, ["owner-gate-major-bump"]);
});

test("classifies schema and migration paths as schema", () => {
  const result = classifyPullRequestRisk([
    "prisma/schema.prisma",
    "prisma/migrations/20260726000000_example/migration.sql",
    "src/lib/api-auth.ts",
  ]);

  assert.equal(result.risk, "schema");
  assert.equal(result.schema, true);
  assert.equal(result.tierC, true);
  assert.equal(result.schemaFiles.length, 2);
});

test("classifies review-gate control changes as Tier C", () => {
  const result = classifyPullRequestRisk([
    ".github/review-evidence-trust.json",
    ".github/workflows/pr-review-evidence.yml",
    "scripts/pr-risk-classifier.mjs",
  ]);

  assert.equal(result.risk, "tier-c");
  assert.equal(result.tierCFiles.length, 3);
});

test("classifies the operating contract and gate twin as Tier C (#1455)", () => {
  for (const file of ["AGENTS.md", ".agents/gate.json"]) {
    const result = classifyPullRequestRisk([file]);

    assert.equal(result.risk, "tier-c", `${file} must classify tier-c`);
    assert.equal(result.tierC, true, `${file} must set tierC`);
    assert.equal(result.ownerGated, true, `${file} must be owner-gated`);
    assert.deepEqual(result.tierCFiles, [file]);
    assert.equal(
      result.tierCReason,
      "sensitive",
      `${file} must land in the sensitive (owner) tier, not the delegated one`
    );
    assert.equal(result.tierCSensitive, true, `${file} must be sensitive`);
    assert.equal(result.ownerRequired, true, `${file} must require the owner`);
    assert.equal(result.delegated, false, `${file} must not be delegable`);
    assert.deepEqual(result.tierCSensitiveFiles, [file]);
  }
});

test("classifies review-evidence carryover script alone as Tier C", () => {
  const result = classifyPullRequestRisk(["scripts/pr-review-carryover.mjs"]);

  assert.equal(result.risk, "tier-c");
  assert.equal(result.tierC, true);
  assert.equal(result.ownerGated, true);
  assert.deepEqual(result.tierCFiles, ["scripts/pr-review-carryover.mjs"]);
});

test("rejects malformed file inputs instead of silently classifying routine", () => {
  assert.throws(() => classifyPullRequestRisk([null]), /non-empty string/);
  assert.throws(() => classifyPullRequestRisk("src/app/page.tsx"), /array/);
});

test("Tier-C delegation distinguishes delegated and sensitive surfaces (2026-08-03)", () => {
  const authSurface = classifyPullRequestRisk(["src/lib/authz.ts"]);
  const secretsSurface = classifyPullRequestRisk(["src/lib/api-secret-store.ts"]);
  const billingSurface = classifyPullRequestRisk(["src/app/billing/actions.ts"]);

  assert.equal(authSurface.tierC, true);
  assert.equal(authSurface.tierCReason, "delegated");
  assert.equal(authSurface.delegated, true);
  assert.equal(authSurface.ownerRequired, false);
  assert.equal(secretsSurface.tierC, true);
  assert.equal(secretsSurface.tierCReason, "sensitive");
  assert.equal(secretsSurface.ownerRequired, true);
  assert.equal(secretsSurface.delegated, false);
  assert.equal(billingSurface.tierC, true);
  assert.equal(billingSurface.tierCReason, "sensitive");
  assert.equal(billingSurface.ownerRequired, true);
  assert.equal(billingSurface.delegated, false);
});

test("label-only Tier-C metadata is delegated, not owner-required (Mark 2026-10-05)", () => {
  const result = classifyPullRequestRisk(["docs/README.md"], {
    prLabels: ["owner-gate-tierc"],
  });

  assert.equal(result.tierC, true);
  assert.equal(result.tierCReason, "delegated");
  assert.equal(result.tierCSensitive, false);
  assert.equal(result.ownerRequired, false);
  assert.equal(result.delegated, true);

  // The same holds when the label arrives through a linked issue.
  const linked = classifyPullRequestRisk(["src/lib/claims.ts"], {
    linkedIssueLabels: ["owner-gate-tierc"],
  });
  assert.equal(linked.ownerRequired, false);
  assert.equal(linked.delegated, true);
});

test("owner gate carve-outs (Mark 2026-10-05): only control files, secrets/billing, and schema need the owner", () => {
  const ownerRequired = [
    "AGENTS.md",
    "CLAUDE.md",
    "plugins/conference-os-dev/AGENTS.md",
    "docs/CLAUDE.md",
    ".grok/settings.json",
    ".codex/config.toml",
    ".agents/gate.json",
    ".github/review-evidence-trust.json",
    ".github/workflows/merge-on-green.yml",
    ".github/workflows/pr-review-evidence.yml",
    "scripts/merge-on-green.mjs",
    "scripts/pr-review-evidence.mjs",
    "scripts/pr-risk-classifier.mjs",
    "src/lib/stripe-client.ts",
    "src/lib/secret-store.ts",
    "src/lib/api-key-rotation.ts",
    "src/app/checkout/page.tsx",
    "src/app/billing/page.tsx",
    "src/lib/payments/refund.ts",
    "src/app/api/webhooks/stripe/route.ts",
    "prisma/schema.prisma",
    "prisma/migrations/20261005000000_add/migration.sql",
  ];
  for (const file of ownerRequired) {
    const result = classifyPullRequestRisk([file]);
    assert.equal(result.ownerRequired, true, file);
    assert.equal(result.delegated, false, file);
    assert.equal(result.ownerGated, true, file);
  }
  const schemaLabel = classifyPullRequestRisk(["src/app/page.tsx"], {
    prLabels: ["owner-gate-schema"],
  });
  assert.equal(schemaLabel.ownerRequired, true);

  const delegated = [
    "src/middleware.ts",
    "src/lib/mcp-acl.ts",
    "src/lib/auth/session.ts",
    "src/lib/consent-banner.tsx",
    "src/lib/esp/beehiiv.ts",
    ".github/workflows/security-gate.yml",
    ".github/workflows/pr-risk-triage.yml",
  ];
  for (const file of delegated) {
    const result = classifyPullRequestRisk([file]);
    assert.equal(result.tierC, true, file);
    assert.equal(result.ownerRequired, false, file);
    assert.equal(result.delegated, true, file);
  }

  const majorBump = classifyPullRequestRisk(["package.json"], {
    prLabels: ["owner-gate-major-bump"],
  });
  assert.equal(majorBump.majorBump, true);
  assert.equal(majorBump.risk, "major-bump");
  assert.equal(majorBump.ownerRequired, false);
  assert.equal(majorBump.delegated, true);
});

test("owner-gate-sensitive always escalates delegated Tier-C work", () => {
  const result = classifyPullRequestRisk(["src/lib/authz.ts"], {
    prLabels: ["owner-gate-sensitive"],
  });

  assert.equal(result.tierC, true);
  assert.equal(result.tierCReason, "sensitive");
  assert.equal(result.tierCSensitive, true);
  assert.equal(result.ownerRequired, true);
  assert.equal(result.delegated, false);
  assert.deepEqual(result.gateLabels, ["owner-gate-sensitive"]);
});

test("owner-gate-sensitive alone is owner-required", () => {
  const result = classifyPullRequestRisk([], {
    prLabels: ["owner-gate-sensitive"],
  });

  assert.equal(result.tierC, true);
  assert.equal(result.tierCReason, "sensitive");
  assert.equal(result.tierCSensitive, true);
  assert.equal(result.ownerRequired, true);
  assert.equal(result.delegated, false);
});


test("control-file gate split: 6 core stay owner-only, 3 peripheral delegated (Mark 2026-08-24)", () => {
  const sensitive = [
    "scripts/pr-risk-classifier.mjs",
    "scripts/merge-on-green.mjs",
    "scripts/pr-review-evidence.mjs",
    ".github/workflows/merge-on-green.yml",
    ".github/workflows/pr-review-evidence.yml",
    ".github/review-evidence-trust.json",
    "AGENTS.md",
    ".agents/gate.json",
  ];
  for (const f of sensitive) {
    const r = classifyPullRequestRisk([f]);
    assert.equal(r.ownerRequired, true, `${f} must stay owner-attest-only (defines authority)`);
    assert.equal(r.tierCReason, "sensitive", `${f} must be sensitive`);
  }
  const delegated = [
    ".github/workflows/dependabot-risk-triage.yml",
    ".github/workflows/pr-risk-triage.yml",
    "scripts/pr-review-carryover.mjs",
  ];
  for (const f of delegated) {
    const r = classifyPullRequestRisk([f]);
    assert.equal(r.ownerGated, true, `${f} stays owner-gated`);
    assert.equal(r.ownerRequired, false, `${f} rides delegated review, not owner-attest-only`);
    assert.equal(r.tierCReason, "delegated", `${f} must be delegated`);
  }
});

const revision = { base: "a".repeat(40), head: "b".repeat(40), count: 1 };

test("requires a complete large sync including the last page and unusual paths", () => {
  const rows = Array.from({ length: 2663 }, (_, i) => ({ filename: `src/file-${i}.ts` }));
  rows[10].filename = "docs/a\nsecond line.md";
  const paths = new Set(rows.map(row => row.filename));
  const pr = { ...revision, count: rows.length };
  assert.deepEqual(verifyRiskPaths(pr, pr, rows, paths, pr.head), [...paths]);
  assert.throws(() => verifyRiskPaths(pr, pr, rows.slice(0, -1), paths), /count/);
  const capped = { ...revision, count: 3001 };
  const pageLimit = Array.from({ length: 3000 }, (_, i) => ({ filename: String(i) }));
  assert.throws(() => verifyRiskPaths(capped, capped, pageLimit, paths), /count/);
});

test("rejects equal-size substitutions, moved revisions and duplicate pages", () => {
  const row = { filename: "src/safe.ts" };
  const paths = new Set([row.filename]);
  const moved = "c".repeat(40);
  for (const after of [{ ...revision, head: moved }, { ...revision, base: moved }]) {
    assert.throws(() => verifyRiskPaths(revision, after, [row], paths), /revision/);
  }
  assert.throws(() => verifyRiskPaths(revision, revision, [row], paths, moved), /revision/);
  assert.throws(() => verifyRiskPaths(revision, revision, [row], new Set(["prisma/schema.prisma"])), /immutable/);
  const pair = { ...revision, count: 2 };
  assert.throws(() => verifyRiskPaths(pair, pair, [row, row], paths), /duplicate/);
});

test("a renamed schema keeps its original risk, and a proven empty diff stays empty", () => {
  const row = { status: "renamed", filename: "docs/old.txt", previous_filename: "prisma/schema.prisma" };
  const paths = new Set([row.filename, row.previous_filename]);
  const verified = verifyRiskPaths(revision, revision, [row], paths);
  assert.equal(classifyPullRequestRisk(verified).schema, true);
  assert.throws(() => verifyRiskPaths(revision, revision, [{ ...row, previous_filename: null }], paths), /rename/);
  const empty = { ...revision, count: 0 };
  assert.deepEqual(verifyRiskPaths(empty, empty, [], new Set()), []);
  assert.throws(() => verifyRiskPaths(empty, empty, [], null), /immutable/);
});

test("#953 names the files the owner merges by hand", () => {
  const ownerMerge = [
    "AGENTS.md",
    "docs/CLAUDE.md",
    ".agents/gate.json",
    ".codex/config.toml",
    ".github/review-evidence-trust.json",
    ".github/workflows/ci.yml",
    ".github/workflows/dependabot-risk-triage.yml",
    ".github/actions/setup/action.yml",
    "scripts/merge-on-green.mjs",
    "scripts/pr-review-evidence.mjs",
    "scripts/pr-review-carryover.mjs",
    "scripts/pr-risk-classifier.mjs",
    "docs/runbooks/risk-based-development.md",
  ];
  const others = [
    "src/app/page.tsx",
    "src/lib/stripe.ts",
    "prisma/schema.prisma",
    "package.json",
    "docs/runbooks/merge-cadence.md",
    "scripts/merge-on-green.test.mjs",
  ];
  assert.deepEqual(
    classifyPullRequestRisk([...others, ...ownerMerge]).ownerMergeFiles,
    ownerMerge
  );
  assert.deepEqual(classifyPullRequestRisk(others).ownerMergeFiles, []);
});
