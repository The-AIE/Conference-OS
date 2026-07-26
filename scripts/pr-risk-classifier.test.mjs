/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { classifyPullRequestRisk } from "./pr-risk-classifier.mjs";

test("classifies ordinary application and documentation paths as routine", () => {
  assert.deepEqual(
    classifyPullRequestRisk(["src/app/page.tsx", "docs/README.md"]),
    {
      risk: "routine",
      schema: false,
      tierC: false,
      majorBump: false,
      ownerGated: false,
      schemaFiles: [],
      tierCFiles: [],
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

test("rejects malformed file inputs instead of silently classifying routine", () => {
  assert.throws(() => classifyPullRequestRisk([null]), /non-empty string/);
  assert.throws(() => classifyPullRequestRisk("src/app/page.tsx"), /array/);
});
