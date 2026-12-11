/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  analyzeMutationProof,
  isGuardSensorFile,
  MUTATION_PROOF_ENFORCEMENT_PATHS,
  parseQualityMetadata,
  pathsFromDiffNameStatus,
} from "../../scripts/agent-quality-sensors-lib.mjs";

const REPOSITORY = "The-AIE/Conference-OS";
const GUARD_FILE = "scripts/database-env-guard.mjs";
const SRC_GUARD = "src/lib/demo-mode-guard.ts";
const NAMED_TEST = "tests/unit/database-env-guard.test.ts";

function metadata(body = "") {
  return parseQualityMetadata(body, REPOSITORY);
}

function analyze(body: string, changedFiles: string[]) {
  return analyzeMutationProof({
    changedFiles,
    metadata: metadata(body),
  });
}

describe("mutation-proof sensor (#1485)", () => {
  it("blocks a guard file change with no marker", () => {
    const result = analyze("", [GUARD_FILE]);
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/database-env-guard\.mjs/);
    expect(result.blockers.join("\n")).toMatch(/Mutation-proof:/);
  });

  it("blocks when the marker names a test that is not in the diff", () => {
    const result = analyze(
      `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
      [GUARD_FILE]
    );
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/not in this PR's changed files/);
    expect(result.blockers.join("\n")).toMatch(/database-env-guard\.test\.ts/);
    expect(result.blockers.join("\n")).not.toMatch(/Add "- Mutation-proof:/);
  });

  it("passes and emits a notice when the named test is in the diff", () => {
    const result = analyze(
      `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
      [GUARD_FILE, NAMED_TEST]
    );
    expect(result.passed).toBe(true);
    expect(result.notices).toHaveLength(1);
    expect(result.notices.join("\n")).toMatch(/database-env-guard\.test\.ts/);
    expect(result.notices.join("\n")).toMatch(/#1485/);
  });

  it("blocks when the marker names the changed guard file itself", () => {
    const guard = "src/lib/seed-fixture-guards.ts";
    const result = analyze(
      `- Mutation-proof: broke it -> ${guard} #1485`,
      [guard]
    );
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/must be a test file/);
    expect(result.blockers.join("\n")).not.toMatch(
      /not in this PR's changed files/
    );
  });

  it("blocks when the marker names a non-test file present in the diff", () => {
    const result = analyze(
      "- Mutation-proof: broke it -> README.md #1485",
      ["src/lib/seed-fixture-guards.ts", "README.md"]
    );
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/must be a test file/);
    expect(result.blockers.join("\n")).not.toMatch(
      /not in this PR's changed files/
    );
  });

  it("prefers the test-file message when the named path is neither a test nor in the diff", () => {
    const result = analyze(
      "- Mutation-proof: broke it -> docs/README.md #1485",
      [GUARD_FILE]
    );
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/must be a test file/);
    expect(result.blockers.join("\n")).not.toMatch(
      /not in this PR's changed files/
    );
  });

  it("blocks two Mutation-proof markers", () => {
    const result = analyze(
      `- Mutation-proof: first -> ${NAMED_TEST} #1485\n- Mutation-proof: second -> ${NAMED_TEST} #1485`,
      [GUARD_FILE, NAMED_TEST]
    );
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/at most one/);
    expect(result.blockers.join("\n")).toMatch(/database-env-guard\.mjs/);
  });

  it("blocks a marker with no issue link", () => {
    const result = analyze(
      `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST}`,
      [GUARD_FILE, NAMED_TEST]
    );
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toMatch(/must link an issue/);
  });

  it("does not fire for unrelated paths", () => {
    const result = analyze("", [
      "src/lib/event-identity.ts",
      "tests/unit/event-identity.test.ts",
    ]);
    expect(result.passed).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.notices).toEqual([]);
    expect(result.guardFiles).toEqual([]);
  });

  it("does not treat a test file whose name contains guard as a guard change", () => {
    const result = analyze("", ["tests/unit/seed-fixture-guards.test.ts"]);
    expect(result.passed).toBe(true);
    expect(result.guardFiles).toEqual([]);
  });

  it("accepts a repository issue URL in place of #N", () => {
    const result = analyze(
      `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} https://github.com/The-AIE/Conference-OS/issues/1485`,
      [GUARD_FILE, NAMED_TEST]
    );
    expect(result.passed).toBe(true);
    expect(result.notices.join("\n")).toMatch(/#1485/);
  });

  it("treats src/lib guard files the same as scripts/ guards", () => {
    const result = analyze("", [SRC_GUARD]);
    expect(result.passed).toBe(false);
    expect(result.guardFiles).toEqual([SRC_GUARD]);
  });

  it("does not treat scripts/*.test.mjs next to a guard as a guard change", () => {
    const result = analyze("", ["scripts/database-env-guard.test.mjs"]);
    expect(result.passed).toBe(true);
    expect(result.guardFiles).toEqual([]);
  });

  it.each([...MUTATION_PROOF_ENFORCEMENT_PATHS])(
    "fires for enforcement-chain path %s",
    (path) => {
      const result = analyze("", [path]);
      expect(result.passed).toBe(false);
      expect(result.guardFiles).toEqual([path]);
      expect(result.blockers.join("\n")).toMatch(
        /stated, reviewable claim that a mutation proof exists/
      );
    }
  );

  it("accepts a named proof when an enforcement-chain test file changes", () => {
    for (const path of [
      "scripts/agent-quality-sensors.test.mjs",
      "tests/unit/agent-mutation-proof.test.ts",
      "scripts/agent-mutation-proof-execute.test.mjs",
      "tests/unit/agent-mutation-proof-execute.test.ts",
      "tests/unit/agent-mutation-proof-execute-kill.test.ts",
    ]) {
      const selfNamed = analyze(
        `- Mutation-proof: inverted the continue-on-error assertion -> ${path} #1485`,
        [path]
      );
      expect(selfNamed.passed).toBe(true);
      expect(selfNamed.guardFiles).toEqual([path]);

      const otherNamed = analyze(
        `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
        [path, NAMED_TEST]
      );
      expect(otherNamed.passed).toBe(true);
    }
  });

  it("fires when a rename source was a guard file", () => {
    expect(analyze("", ["scripts/database-env-check.mjs"]).passed).toBe(true);

    const changedFiles = pathsFromDiffNameStatus(
      [
        "R100",
        "scripts/database-env-guard.mjs",
        "scripts/database-env-check.mjs",
        "",
      ].join("\0")
    );
    const result = analyze("", changedFiles);
    expect(result.passed).toBe(false);
    expect(result.guardFiles).toEqual(["scripts/database-env-guard.mjs"]);
  });

  it("describes the marker as a stated claim, not a mutation proof", () => {
    const missing = analyze("", [GUARD_FILE]);
    expect(missing.blockers.join("\n")).toMatch(
      /stated, reviewable claim that a mutation proof exists, not a mutation proof \(#1487\)/
    );

    const accepted = analyze(
      `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
      [GUARD_FILE, NAMED_TEST]
    );
    expect(accepted.notices.join("\n")).toMatch(
      /stated, reviewable claim that a mutation proof exists/
    );
    expect(accepted.notices.join("\n")).toMatch(/not a mutation proof \(#1487\)/);
  });
});

describe("isGuardSensorFile", () => {
  it("matches source guard/sensor files under scripts/ and src/lib/", () => {
    expect(isGuardSensorFile("scripts/database-env-guard.mjs")).toBe(true);
    expect(isGuardSensorFile("scripts/lib/seed-fixture-guards.mjs")).toBe(true);
    expect(isGuardSensorFile("scripts/agent-quality-sensors-lib.mjs")).toBe(
      true
    );
    expect(isGuardSensorFile("src/lib/demo-mode-guard.ts")).toBe(true);
  });

  it("matches the explicit enforcement-chain paths", () => {
    expect([...MUTATION_PROOF_ENFORCEMENT_PATHS]).toEqual([
      "scripts/lib-app-boundary.mjs",
      "scripts/lib/operator-identifiers.mjs",
      "scripts/check-middleware-split.mjs",
      "src/lib/marketing-consent-contract.ts",
      "scripts/agent-mutation-proof.mjs",
      "scripts/agent-quality-sensors-lib.mjs",
      ".github/workflows/agent-quality-sensors.yml",
      "scripts/agent-quality-sensors.test.mjs",
      "tests/unit/agent-mutation-proof.test.ts",
      ".github/workflows/agent-mutation-proof-execute.yml",
      "scripts/agent-mutation-proof-execute.mjs",
      "scripts/agent-mutation-proof-execute-lib.mjs",
      "scripts/agent-mutation-proof-execute.test.mjs",
      "tests/unit/agent-mutation-proof-execute.test.ts",
      "tests/unit/agent-mutation-proof-execute-kill.test.ts",
      ".github/workflows/agent-mutation-proof-verify.yml",
      "scripts/agent-mutation-proof-verify.mjs",
      "scripts/agent-mutation-proof-verify-lib.mjs",
      "scripts/agent-mutation-proof-verify.test.mjs",
    ]);
    for (const path of MUTATION_PROOF_ENFORCEMENT_PATHS) {
      expect(isGuardSensorFile(path)).toBe(true);
    }
  });

  it("rejects test files, non-source files, and paths outside the prefixes", () => {
    expect(isGuardSensorFile("tests/unit/seed-fixture-guards.test.ts")).toBe(
      false
    );
    expect(isGuardSensorFile("scripts/database-env-guard.test.mjs")).toBe(false);
    expect(isGuardSensorFile("scripts/database-env-guard.md")).toBe(false);
    expect(isGuardSensorFile("src/components/demo-mode-guard.ts")).toBe(false);
    expect(
      isGuardSensorFile(".github/workflows/other-quality-sensors.yml")
    ).toBe(false);
    expect(isGuardSensorFile("scripts/other-mutation-proof.mjs")).toBe(false);
  });

  it("classifies only the exact operator identifier loader path", () => {
    expect(isGuardSensorFile("scripts/lib/operator-identifiers.mjs")).toBe(true);
    expect(
      isGuardSensorFile("scripts/lib/operator-identifiers.mjs.bak")
    ).toBe(false);
    expect(
      isGuardSensorFile("scripts/lib/operator-identifiers.test.mjs")
    ).toBe(false);
    expect(
      isGuardSensorFile("scripts/lib/operator-identifiers/loader.mjs")
    ).toBe(false);
    expect(
      isGuardSensorFile("other/scripts/lib/operator-identifiers.mjs")
    ).toBe(false);
  });
});
