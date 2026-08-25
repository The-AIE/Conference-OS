/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOOLEAN_KILL,
  createMutationProofFixture,
  mutationProofBody,
  operatorFixtures,
  readUnifiedDiff,
  runExecuteCli,
} from "../../scripts/agent-mutation-proof-execute-test-helpers.mjs";
import {
  OPERATOR_BOOLEAN_LITERAL_INVERSION,
  OPERATOR_DELETE_THROW,
  OPERATOR_NEGATE_CONDITION,
  OPERATOR_UNWRAP_VALIDATED_RETURN,
  OPERATORS,
  changedLineRangesFromUnifiedDiff,
  classifySpawnedTestRun,
  generateMutants,
  parseNodeTestTap,
} from "../../scripts/agent-mutation-proof-execute-lib.mjs";

const fixtures: string[] = [];

afterEach(() => {
  for (const dir of fixtures.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fx(options: Parameters<typeof createMutationProofFixture>[0]) {
  const created = createMutationProofFixture(options);
  fixtures.push(created.dir);
  return created;
}

function nodeTap(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "mutation-proof-tap-"));
  fixtures.push(dir);
  const file = join(dir, "case.test.mjs");
  writeFileSync(file, source);
  const spawned = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", file],
    { encoding: "utf8" }
  );
  return `${spawned.stdout ?? ""}${spawned.stderr ?? ""}`;
}

function resolveGitBinary(): string {
  const which = spawnSync("which", ["git"], { encoding: "utf8" });
  const path = which.stdout.trim();
  if (which.status !== 0 || !path) {
    throw new Error("could not resolve git binary for fail-closed shim");
  }
  return path;
}

const ops = operatorFixtures();

// Real CLI subprocesses (spawnSync, default 8s mutant timeout). Vitest's
// 5s testTimeout flakes these under full-suite parallelism (#1543). The
// describe bound is runExecuteCli's 60s spawnSync budget so the helper
// timeout is the thing that fires, not a tighter Vitest cap (#1548).
describe("mutation-proof execute CLI (#1487)", { timeout: 60_000 }, () => {
  it("test detects the mutation → KILLED, exit 0", () => {
    const fixture = fx(BOOLEAN_KILL);
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("KILLED");
    expect(result.status).toBe(0);
  });

  it("deliberately vacuous named test (asserts only that a function is defined) → SURVIVED", () => {
    const namedTestPath = "scripts/bool-guard.test.mjs";
    const fixture = fx({
      namedTestPath,
      baseFiles: BOOLEAN_KILL.baseFiles,
      headFiles: {
        ...BOOLEAN_KILL.headFiles,
        [namedTestPath]: `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./bool-guard.mjs";
test("is defined", () => {
  assert.equal(typeof isAllowed, "function");
});
`,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("SURVIVED");
    expect(result.status).toBe(0);
    expect(result.mutants.length).toBeGreaterThanOrEqual(1);
  });

  it("stillborn is not a kill — a mutant that times out → ERROR, never KILLED", () => {
    const namedTestPath = "scripts/hang-guard.test.mjs";
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/hang-guard.mjs": `export function shouldContinue(flag) {
  if (!flag) {
    return false;
  }
  return true;
}
`,
        [namedTestPath]: `import assert from "node:assert/strict";
import test from "node:test";
import { shouldContinue } from "./hang-guard.mjs";
test("does not spin", () => {
  while (shouldContinue(true)) {
    /* hang if the mutant keeps the loop live */
  }
  assert.equal(true, true);
});
`,
      },
      headFiles: {
        "scripts/hang-guard.mjs": `export function shouldContinue(flag) {
  if (flag) {
    return false;
  }
  return true;
}
`,
        [namedTestPath]: `import assert from "node:assert/strict";
import test from "node:test";
import { shouldContinue } from "./hang-guard.mjs";
test("does not spin", () => {
  while (shouldContinue(true)) {
    /* hang if the mutant keeps the loop live */
  }
  assert.equal(true, true);
});
`,
      },
    });
    const result = runExecuteCli(fixture, {
      env: { MUTATION_PROOF_MUTANT_TIMEOUT_MS: "1500" },
    });
    expect(result.verdict).toBe("ERROR");
    expect(result.verdict).not.toBe("KILLED");
    expect(result.status).not.toBe(0);
  });

  it("mixed kill + survive → overall KILLED", () => {
    const namedTestPath = "scripts/mixed-guard.test.mjs";
    const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { a } from "./mixed-guard.mjs";
test("a is true", () => {
  assert.equal(a(), true);
});
`;
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/mixed-guard.mjs": `export function a() {
  return false;
}
export function b() {
  return false;
}
`,
        [namedTestPath]: testSource,
      },
      headFiles: {
        "scripts/mixed-guard.mjs": `export function a() {
  return true;
}
export function b() {
  return true;
}
`,
        [namedTestPath]: testSource,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("KILLED");
    expect(result.status).toBe(0);
    expect(result.mutants.some((mutant) => mutant.status === "survived")).toBe(
      true
    );
    expect(result.mutants.some((mutant) => mutant.status === "killed")).toBe(
      true
    );
  });

  it("red baseline → ERROR: red-baseline", () => {
    const namedTestPath = "scripts/bool-guard.test.mjs";
    const fixture = fx({
      namedTestPath,
      baseFiles: BOOLEAN_KILL.baseFiles,
      headFiles: {
        ...BOOLEAN_KILL.headFiles,
        [namedTestPath]: `import assert from "node:assert/strict";
import test from "node:test";
test("already red", () => {
  assert.equal(1, 0);
});
`,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("red-baseline");
    expect(result.status).not.toBe(0);
  });

  it("no mutants generatable (comment-only change to a subject) → ERROR: no-mutants", () => {
    const namedTestPath = "scripts/comment-guard.test.mjs";
    const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./comment-guard.mjs";
test("allows", () => {
  assert.equal(isAllowed(), true);
});
`;
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/comment-guard.mjs": `export function isAllowed() {
  return true;
}
`,
        [namedTestPath]: testSource,
      },
      headFiles: {
        "scripts/comment-guard.mjs": `export function isAllowed() {
  // comment-only change
  return true;
}
`,
        [namedTestPath]: testSource,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("no-mutants");
    expect(result.status).not.toBe(0);
  });

  it("named test missing → ERROR: missing-test", () => {
    const fixture = fx({
      namedTestPath: "scripts/missing.test.mjs",
      baseFiles: BOOLEAN_KILL.baseFiles,
      headFiles: {
        "scripts/bool-guard.mjs": BOOLEAN_KILL.headFiles["scripts/bool-guard.mjs"],
      },
      body: mutationProofBody("scripts/missing.test.mjs"),
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("missing-test");
    expect(result.status).not.toBe(0);
  });

  it("named test exists but is not collected → ERROR: uncollected-test", () => {
    const namedTestPath = "tests/helpers/not-collected.test.ts";
    const fixture = fx({
      namedTestPath,
      baseFiles: BOOLEAN_KILL.baseFiles,
      headFiles: {
        "scripts/bool-guard.mjs": BOOLEAN_KILL.headFiles["scripts/bool-guard.mjs"],
        [namedTestPath]: `import { expect, it } from "vitest";
it("exists", () => {
  expect(true).toBe(true);
});
`,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("uncollected-test");
    expect(result.status).not.toBe(0);
  });

  it("zero tests executed → tool failure uncollected-test", () => {
    const namedTestPath = "tests/unit/empty.test.ts";
    const fixture = fx({
      namedTestPath,
      baseFiles: BOOLEAN_KILL.baseFiles,
      headFiles: {
        "scripts/bool-guard.mjs": BOOLEAN_KILL.headFiles["scripts/bool-guard.mjs"],
        [namedTestPath]: `// no tests collected
`,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("uncollected-test");
    expect(result.status).not.toBe(0);
  });

  it("unparseable guard → ERROR: parse-failed", () => {
    const namedTestPath = "scripts/bool-guard.test.mjs";
    const fixture = fx({
      namedTestPath,
      baseFiles: BOOLEAN_KILL.baseFiles,
      headFiles: {
        "scripts/bool-guard.mjs": `export function isAllowed( {
  return true;
}
`,
        [namedTestPath]: BOOLEAN_KILL.headFiles["scripts/bool-guard.test.mjs"],
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("parse-failed");
    expect(result.status).not.toBe(0);
  });

  it("flake disagreement → ERROR: flake-disagreement, not credited", () => {
    const namedTestPath = "scripts/flake-guard.test.mjs";
    const testSource = `import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { isAllowed } from "./flake-guard.mjs";

const counterPath = join(dirname(fileURLToPath(import.meta.url)), ".flake-counter");

test("flakes on the inverted return", () => {
  const value = isAllowed();
  if (value !== true) {
    const n = existsSync(counterPath) ? Number(readFileSync(counterPath, "utf8")) : 0;
    writeFileSync(counterPath, String(n + 1));
    if (n + 1 === 1) {
      assert.equal(value, true);
    }
    return;
  }
  assert.equal(value, true);
});
`;
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/flake-guard.mjs": `export function isAllowed() {
  return false;
}
`,
        [namedTestPath]: testSource,
      },
      headFiles: {
        "scripts/flake-guard.mjs": `export function isAllowed() {
  return true;
}
`,
        [namedTestPath]: testSource,
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("flake-disagreement");
    expect(result.verdict).not.toBe("KILLED");
    expect(result.status).not.toBe(0);
  });

  it("confinement: an unchanged line three lines from a one-line edit produces no mutant", () => {
    const namedTestPath = "scripts/confine-guard.test.mjs";
    const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { b } from "./confine-guard.mjs";
test("b is true", () => {
  assert.equal(b(), true);
});
`;
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/confine-guard.mjs": `export function a() {
  return true;
}

export function b() {
  return false;
}
`,
        [namedTestPath]: testSource,
      },
      headFiles: {
        "scripts/confine-guard.mjs": `export function a() {
  return true;
}

export function b() {
  return true;
}
`,
        [namedTestPath]: testSource,
      },
    });
    const diff = readUnifiedDiff(fixture);
    const files = changedLineRangesFromUnifiedDiff(diff);
    const subject = files.find((file) =>
      (file.newPath || file.path)?.endsWith("confine-guard.mjs")
    );
    expect(subject).toBeTruthy();
    const source = readFileSync(
      join(fixture.dir, "scripts/confine-guard.mjs"),
      "utf8"
    );
    const mutants = generateMutants(
      source,
      "scripts/confine-guard.mjs",
      subject!.ranges
    );
    expect(mutants.every((mutant) => mutant.line !== 2)).toBe(true);
    expect(mutants.some((mutant) => mutant.line === 2)).toBe(false);
    expect(mutants.length).toBeGreaterThanOrEqual(1);

    const result = runExecuteCli(fixture);
    expect(result.mutants.every((mutant) => mutant.line !== 2)).toBe(true);
    expect(result.verdict).toBe("KILLED");
  });

  it("YAML-only change → SKIP (not no-mutants)", () => {
    const fixture = fx({
      namedTestPath: "scripts/named.test.mjs",
      baseFiles: {
        ".github/workflows/agent-quality-sensors.yml": "name: sensors\n",
      },
      headFiles: {
        ".github/workflows/agent-quality-sensors.yml":
          "name: sensors\n# comment\n",
      },
    });
    const result = runExecuteCli(fixture);
    expect(result.verdict).toBe("SKIP");
    expect(result.reason).not.toBe("no-mutants");
    expect(result.status).toBe(0);
  });

  it("no guard change / no marker → SKIP", { timeout: 120_000 }, () => {
    const noGuard = fx({
      namedTestPath: "scripts/named.test.mjs",
      baseFiles: { "README.md": "a\n" },
      headFiles: { "README.md": "b\n" },
      body: mutationProofBody("scripts/named.test.mjs"),
    });
    const noGuardResult = runExecuteCli(noGuard);
    expect(noGuardResult.verdict).toBe("SKIP");
    expect(noGuardResult.status).toBe(0);

    const noMarker = fx({
      ...BOOLEAN_KILL,
      body: "",
    });
    const noMarkerResult = runExecuteCli(noMarker);
    expect(noMarkerResult.verdict).toBe("SKIP");
    expect(noMarkerResult.status).toBe(0);
  });

  it("strings and comments do not mutate", () => {
    const namedTestPath = "scripts/string-guard.test.mjs";
    const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./string-guard.mjs";
test("allows", () => {
  assert.equal(isAllowed(), true);
});
`;
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/string-guard.mjs": `export function isAllowed() {
  const msg = "old";
  // old comment
  return true;
}
`,
        [namedTestPath]: testSource,
      },
      headFiles: {
        "scripts/string-guard.mjs": `export function isAllowed() {
  const msg = "return true";
  // if (x) throw new Error("no")
  return true;
}
`,
        [namedTestPath]: testSource,
      },
    });
    const diff = readUnifiedDiff(fixture);
    const files = changedLineRangesFromUnifiedDiff(diff);
    const subject = files.find((file) =>
      (file.newPath || file.path)?.endsWith("string-guard.mjs")
    );
    const source = readFileSync(
      join(fixture.dir, "scripts/string-guard.mjs"),
      "utf8"
    );
    const mutants = generateMutants(
      source,
      "scripts/string-guard.mjs",
      subject!.ranges
    );
    expect(
      mutants.every(
        (mutant) =>
          mutant.operator === OPERATOR_BOOLEAN_LITERAL_INVERSION &&
          mutant.line === 4
      )
    ).toBe(true);
    expect(mutants.some((mutant) => mutant.line === 2)).toBe(false);
    expect(mutants.some((mutant) => mutant.line === 3)).toBe(false);
  });

  it("file restored after a spawned test-runner crash", () => {
    const namedTestPath = "scripts/crash-guard.test.mjs";
    const original = `export function isAllowed() {
  return true;
}
`;
    const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./crash-guard.mjs";
if (isAllowed() === false) {
  process.kill(process.pid, "SIGKILL");
}
test("is true", () => {
  assert.equal(isAllowed(), true);
});
`;
    const fixture = fx({
      namedTestPath,
      baseFiles: {
        "scripts/crash-guard.mjs": `export function isAllowed() {
  return false;
}
`,
        [namedTestPath]: testSource,
      },
      headFiles: {
        "scripts/crash-guard.mjs": original,
        [namedTestPath]: testSource,
      },
    });
    const result = runExecuteCli(fixture);
    expect(readFileSync(join(fixture.dir, "scripts/crash-guard.mjs"), "utf8")).toBe(
      original
    );
    expect(result.verdict).not.toBe("KILLED");
  });

  it("dirty subject path refuses to run and leaves the uncommitted bytes intact", () => {
    const fixture = fx(BOOLEAN_KILL);
    const subject = join(fixture.dir, "scripts/bool-guard.mjs");
    const head = readFileSync(subject, "utf8");
    const dirty =
      "export function isAllowed() {\n  return true; // DIRTY_PAYLOAD_UNCOMMITTED\n}\n";
    expect(dirty).not.toBe(head);
    writeFileSync(subject, dirty);
    const result = runExecuteCli(fixture);
    expect(readFileSync(subject, "utf8")).toBe(dirty);
    expect(readFileSync(subject, "utf8")).not.toBe(head);
    expect(result.status).not.toBe(0);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("dirty-working-tree");
    expect(result.stdout).not.toContain("MUTATION_PROOF_MUTANT=");
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "scripts/bool-guard.mjs"
    );
  });

  it("refuses to write when git status itself cannot run (fail closed)", () => {
    const fixture = fx(BOOLEAN_KILL);
    const subject = join(fixture.dir, "scripts/bool-guard.mjs");
    const head = readFileSync(subject, "utf8");
    const dirty =
      "export function isAllowed() {\n  return true; // DIRTY_PAYLOAD_STATUS_UNAVAILABLE\n}\n";
    expect(dirty).not.toBe(head);
    writeFileSync(subject, dirty);

    const shimDir = mkdtempSync(join(tmpdir(), "git-status-fail-"));
    fixtures.push(shimDir);
    const realGit = resolveGitBinary();
    writeFileSync(
      join(shimDir, "git"),
      `#!/bin/sh
if [ "$1" = "status" ]; then
  echo "simulated git status failure" >&2
  exit 128
fi
exec ${JSON.stringify(realGit)} "$@"
`
    );
    chmodSync(join(shimDir, "git"), 0o755);

    const result = runExecuteCli(fixture, {
      env: { PATH: `${shimDir}:${process.env.PATH ?? ""}` },
    });
    expect(readFileSync(subject, "utf8")).toBe(dirty);
    expect(readFileSync(subject, "utf8")).not.toBe(head);
    expect(result.status).not.toBe(0);
    expect(result.verdict).toBe("ERROR");
    expect(result.reason).toBe("dirty-working-tree");
    expect(result.stdout).not.toContain("MUTATION_PROOF_MUTANT=");
  });
});

describe("one fixture per operator (#1487)", { timeout: 60_000 }, () => {
  it.each([
    ["boolean-literal-inversion", ops.boolean, OPERATOR_BOOLEAN_LITERAL_INVERSION],
    ["unwrap-validated-return", ops.unwrap, OPERATOR_UNWRAP_VALIDATED_RETURN],
    ["delete-throw", ops.throw, OPERATOR_DELETE_THROW],
    ["negate-condition", ops.negate, OPERATOR_NEGATE_CONDITION],
  ] as const)(
    "%s kill-fixture is KILLED and survives when that operator is removed",
    (_name, spec, operator) => {
      const fixture = fx(spec);
      const result = runExecuteCli(fixture);
      expect(result.verdict).toBe("KILLED");
      expect(result.status).toBe(0);
      expect(result.mutants.some((mutant) => mutant.operator === operator)).toBe(
        true
      );

      const diff = readUnifiedDiff(fixture);
      const files = changedLineRangesFromUnifiedDiff(diff);
      const subject = files.find((file) =>
        (file.newPath || file.path)?.includes("-guard.mjs")
      );
      const source = readFileSync(
        join(fixture.dir, subject!.newPath || subject!.path!),
        "utf8"
      );
      const without = generateMutants(
        source,
        subject!.newPath || subject!.path!,
        subject!.ranges,
        OPERATORS.filter((id) => id !== operator)
      );
      expect(without).toEqual([]);
    }
  );
});

describe("parseNodeTestTap assertion attribution (#1521)", () => {
  it("credits assertion identity only on the not-ok YAML that carries it, not a decoy elsewhere in the stream", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("assert equal fails", () => {
  assert.equal(1, 2);
});
test("throws a plain error", () => {
  console.log("decoy AssertionError ERR_ASSERTION outside YAML");
  throw new Error("boom not an assertion");
});
`);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.testsExecuted).toBe(2);
    expect(parsed!.failed).toBe(2);
    expect(parsed!.assertionFailures).toBe(1);
    const wholeStream = (tap.match(/ERR_ASSERTION|AssertionError/g) ?? [])
      .length;
    expect(wholeStream).toBeGreaterThan(parsed!.assertionFailures);
  });

  it("a not-ok whose YAML is ERR_ASSERTION / AssertionError still counts as an assertion failure (KILLED path)", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("assert equal fails", () => {
  assert.equal(1, 2);
});
`);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.failed).toBe(1);
    expect(parsed!.assertionFailures).toBe(1);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "assertion-failure" });
  });

  it("a non-assertion not-ok plus a TAP-comment AssertionError decoy is non-assertion-failure, not crash", () => {
    const tap = nodeTap(`import test from "node:test";
test("throws a plain error", () => {
  console.log("decoy AssertionError ERR_ASSERTION outside YAML");
  throw new Error("boom not an assertion");
});
`);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.testsExecuted).toBe(1);
    expect(parsed!.failed).toBe(1);
    expect(parsed!.assertionFailures).toBe(0);
    const wholeStream = (tap.match(/ERR_ASSERTION|AssertionError/g) ?? [])
      .length;
    expect(wholeStream).toBeGreaterThan(0);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "non-assertion-failure" });
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      ).kind
    ).not.toBe("crash");
  });

  it("D1 decoy: throw new Error(\"ERR_ASSERTION\") is not an assertion kill", () => {
    const tap = nodeTap(`import test from "node:test";
test("plain failure", () => { throw new Error("ERR_ASSERTION"); });
`);
    expect(tap).toMatch(/error: 'ERR_ASSERTION'/);
    expect(tap).toMatch(/code: 'ERR_TEST_FAILURE'/);
    expect(tap).not.toMatch(/name: 'AssertionError'/);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.failed).toBe(1);
    expect(parsed!.assertionFailures).toBe(0);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "non-assertion-failure" });
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      ).kind
    ).not.toBe("assertion-failure");
  });

  it("D1 positive: top-level assert.equal(1, 2) is still an assertion kill", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("assert equal fails", () => { assert.equal(1, 2); });
`);
    expect(tap).toMatch(/code: 'ERR_ASSERTION'/);
    expect(tap).toMatch(/name: 'AssertionError'/);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.failed).toBe(1);
    expect(parsed!.assertionFailures).toBe(1);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "assertion-failure" });
  });

  it("D2 nested: indented subtest assert.equal is an assertion kill, not a missed child", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("parent", async (t) => { await t.test("child", () => { assert.equal(1, 2); }); });
`);
    expect(tap).toMatch(/^\s+not ok \d+ - child/m);
    expect(tap).toMatch(/^not ok \d+ - parent/m);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.testsExecuted).toBe(2);
    expect(parsed!.failed).toBe(2);
    expect(parsed!.assertionFailures).toBe(1);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "assertion-failure" });
  });

  it("D2 no-double-count: two failing children, only one assertion, counts as 1", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("parent", async (t) => {
  await t.test("assert child", () => { assert.equal(1, 2); });
  await t.test("throw child", () => { throw new Error("boom"); });
});
`);
    expect(tap).toMatch(/^\s+not ok \d+ - assert child/m);
    expect(tap).toMatch(/^\s+not ok \d+ - throw child/m);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.testsExecuted).toBe(3);
    expect(parsed!.failed).toBe(3);
    expect(parsed!.assertionFailures).toBe(1);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "assertion-failure" });
  });

  it("forged name: Error with name AssertionError is not an assertion kill", () => {
    const tap = nodeTap(`import test from "node:test";
test("forged name", () => { const e = new Error("boom"); e.name = "AssertionError"; throw e; });
`);
    expect(tap).toMatch(/name: 'AssertionError'/);
    expect(tap).toMatch(/code: 'ERR_TEST_FAILURE'/);
    expect(tap).not.toMatch(/code: 'ERR_ASSERTION'/);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.failed).toBe(1);
    expect(parsed!.assertionFailures).toBe(0);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "non-assertion-failure" });
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      ).kind
    ).not.toBe("assertion-failure");
  });

  it("round-2 positive: top-level assert.equal(1, 2) is still an assertion kill", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("assert equal fails", () => { assert.equal(1, 2); });
`);
    expect(tap).toMatch(/code: 'ERR_ASSERTION'/);
    expect(tap).toMatch(/name: 'AssertionError'/);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.failed).toBe(1);
    expect(parsed!.assertionFailures).toBe(1);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "assertion-failure" });
  });

  it("round-2 positive: indented subtest assert.equal still yields one assertion failure", () => {
    const tap = nodeTap(`import assert from "node:assert/strict";
import test from "node:test";
test("parent", async (t) => { await t.test("child", () => { assert.equal(1, 2); }); });
`);
    expect(tap).toMatch(/^\s+not ok \d+ - child/m);
    expect(tap).toMatch(/^not ok \d+ - parent/m);
    const parsed = parseNodeTestTap(tap);
    expect(parsed).not.toBeNull();
    expect(parsed!.testsExecuted).toBe(2);
    expect(parsed!.failed).toBe(2);
    expect(parsed!.assertionFailures).toBe(1);
    expect(
      classifySpawnedTestRun(
        { stdout: tap, stderr: "", status: 1 },
        "node-test"
      )
    ).toEqual({ kind: "assertion-failure" });
  });
});
