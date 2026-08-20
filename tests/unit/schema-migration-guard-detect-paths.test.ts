/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Workflow wiring contract for detect-prisma-paths (#1428).
 *
 * The trigger lives as inline shell in YAML, so the honest sensor is to read
 * the workflow and assert the single grep -qE alternation covers every
 * gate-critical path — not only prisma/**.
 */
describe("workflow wiring contract (#1428 detect-prisma-paths)", () => {
  const yml = readFileSync(
    resolve(process.cwd(), ".github/workflows/schema-migration-guard.yml"),
    "utf8",
  );

  function detectPrismaPathsStep(source: string): string {
    const start = source.indexOf("detect-prisma-paths:");
    expect(start).toBeGreaterThan(-1);
    const rest = source.slice(start);
    const nextJob = rest.search(/\n  [a-zA-Z0-9_-]+:/);
    return nextJob === -1 ? rest : rest.slice(0, nextJob);
  }

  function extractGrepPattern(step: string): string {
    const match = step.match(/grep -qE\s+"\$PATTERN"|grep -qE\s+'([^']+)'/);
    expect(match).not.toBeNull();
    if (match![1]) {
      return match![1];
    }
    const assigned = step.match(/PATTERN='([^']+)'/);
    expect(assigned).not.toBeNull();
    return assigned![1];
  }

  it("uses a single anchored grep alternation that includes gate-critical rehearsal files", () => {
    const step = detectPrismaPathsStep(yml);
    expect(step).toMatch(/set -euo pipefail/);
    expect(step).toMatch(/grep -qE/);

    const pattern = extractGrepPattern(step);
    // Exact-file alternatives must be $-terminated, matching E2E_PATH_PATTERN style.
    expect(pattern).toContain("^(");
    expect(pattern).toContain("prisma/");
    // PATTERN stores ERE escapes as literal backslash-dot sequences.
    expect(pattern).toContain(
      String.raw`\.github/workflows/schema-migration-guard\.yml$`,
    );
    expect(pattern).toContain(
      String.raw`scripts/neon-rehearsal-rollback\.mjs$`,
    );

    // Must not re-open the #648 cost-control hole with a bare scripts/ prefix
    // (exact-file alternatives like scripts/foo.mjs$ remain allowed).
    expect(pattern).not.toMatch(/(^|[|(])scripts\/(\||\))/);
  });

  it("matches the rehearsal workflow and rollback helper under the ERE used in CI", () => {
    const step = detectPrismaPathsStep(yml);
    const pattern = extractGrepPattern(step);
    // The YAML stores an ERE string; JS RegExp accepts the same escapes here.
    const ere = new RegExp(pattern);

    expect(ere.test("prisma/schema.prisma")).toBe(true);
    expect(ere.test("prisma/migrations/20260101000000_x/migration.sql")).toBe(
      true,
    );
    expect(ere.test(".github/workflows/schema-migration-guard.yml")).toBe(true);
    expect(ere.test("scripts/neon-rehearsal-rollback.mjs")).toBe(true);

    // Non-vacuity guards: unrelated paths must stay unmatched.
    expect(ere.test("docs/whatever.md")).toBe(false);
    expect(ere.test("scripts/detect-e2e-paths.mjs")).toBe(false);
    expect(ere.test(".github/workflows/ci.yml")).toBe(false);
  });

  it("echoes which trigger path(s) matched when schema=true", () => {
    const step = detectPrismaPathsStep(yml);
    expect(step).toMatch(/Matched trigger path\(s\):/);
    expect(step).toMatch(/schema=true/);
    expect(step).toMatch(/schema=false/);
  });
});
