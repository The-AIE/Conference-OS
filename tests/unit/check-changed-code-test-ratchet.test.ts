/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  CHECK_NAME,
  GIT_DIFF_ADDED_ARGS,
  addedPathsFromDiffNameStatus,
  evaluateRatchet,
  formatRatchetMessage,
  isTriggerPath,
  main,
  parseNulPaths,
  parseTestRatchetWaiver,
  runCheck,
} from "../../scripts/check-changed-code-test-ratchet.mjs";

const BASE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HEAD = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const WORKFLOW_PATH = new URL(
  "../../.github/workflows/changed-code-test-ratchet.yml",
  import.meta.url
);
const SCRIPT_PATH = new URL(
  "../../scripts/check-changed-code-test-ratchet.mjs",
  import.meta.url
);

function gitForDiff({
  added = [],
  changed = [],
}: {
  added?: string[];
  changed?: string[];
} = {}) {
  return (args: string[]) => {
    if (args[0] === "rev-parse") {
      const token = String(args[args.length - 1]).replace(/\^\{commit\}$/, "");
      if (!/^[0-9a-f]{40}$/i.test(token)) {
        throw new Error(`not a commit: ${token}`);
      }
      return token;
    }
    if (args[0] === "merge-base") return BASE;
    if (args[0] === "diff") {
      if (args.includes("--name-status")) {
        // Without --diff-filter=A a name-status dump includes modifications
        // as `M`. The ratchet must not treat those as newly added.
        const files = args.includes("--diff-filter=A") ? added : changed;
        const status = args.includes("--diff-filter=A") ? "A" : "M";
        return (
          files.map((path) => `${status}\0${path}`).join("\0") +
          (files.length ? "\0" : "")
        );
      }
      return changed.join("\0") + (changed.length ? "\0" : "");
    }
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

function run(added: string[], changed: string[], prBody = "") {
  return runCheck({
    argv: prBody
      ? ["--base", BASE, "--head", HEAD, "--body-file", "PR_BODY"]
      : ["--base", BASE, "--head", HEAD],
    env: { NODE_ENV: "test" },
    runGit: gitForDiff({ added, changed }),
    readFile: (path: string) => (path === "PR_BODY" ? prBody : ""),
  });
}

describe("changed-code test ratchet", () => {
  it("fails when a new src/lib file is added with no tests/ change and names the file", () => {
    const result = run(["src/lib/example.ts"], ["src/lib/example.ts"]);
    expect(result.passed).toBe(false);
    expect(result.triggers).toEqual(["src/lib/example.ts"]);
    expect(result.message).toContain("src/lib/example.ts");
    expect(result.message).toMatch(new RegExp(`${CHECK_NAME}: FAIL`));
    expect(result.message).toContain("- Test-ratchet: untestable");
  });

  it("passes when a new src/lib file is added and an existing test file is touched", () => {
    const result = run(
      ["src/lib/example.ts"],
      ["src/lib/example.ts", "tests/unit/existing.test.ts"]
    );
    expect(result.passed).toBe(true);
    expect(result.reason).toBe("tests-touched");
    expect(result.message).toContain("src/lib/example.ts");
    expect(result.message).toMatch(new RegExp(`${CHECK_NAME}: PASS`));
  });

  it("passes when an existing src/lib file is only modified (added-only scope)", () => {
    const result = run([], ["src/lib/existing.ts"]);
    expect(result.passed).toBe(true);
    expect(result.triggers).toEqual([]);
    expect(result.reason).toBe("no-trigger");
  });

  it("passes when a generated.ts file is added (excluded)", () => {
    const result = run(
      ["src/app/api/some-route/generated.ts"],
      ["src/app/api/some-route/generated.ts"]
    );
    expect(result.passed).toBe(true);
    expect(isTriggerPath("src/app/api/some-route/generated.ts")).toBe(false);
    expect(result.triggers).toEqual([]);
  });

  it("fails loudly when the PR diff cannot be computed, and does not pass", () => {
    const errors: string[] = [];
    const logs: string[] = [];
    const code = main({
      argv: ["--base", BASE, "--head", HEAD],
      runGit: () => {
        throw new Error("fatal: Not a git repository");
      },
      log: (line: string) => logs.push(String(line)),
      error: (line: string) => errors.push(String(line)),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).not.toMatch(/PASS/);
    expect(errors.join("\n")).toMatch(/ERROR: could not compute the PR diff/);
    expect(errors.join("\n")).toMatch(/no new files found/);
    expect(errors.join("\n")).toMatch(/fatal: Not a git repository/);
  });
});

describe("trigger path scoping", () => {
  it("treats src/app/**/actions.ts as a trigger and src/lib/*.d.ts as excluded", () => {
    expect(isTriggerPath("src/app/setup/actions.ts")).toBe(true);
    expect(isTriggerPath("src/lib/example.d.ts")).toBe(false);
    expect(isTriggerPath("src/lib/reports/generated/foo.ts")).toBe(false);
    expect(isTriggerPath("src/lib/example.tsx")).toBe(false);
    expect(isTriggerPath("src/components/button.ts")).toBe(false);
  });

  it("does not treat a modified untested file as a trigger even if tests/ is untouched", () => {
    const analysis = evaluateRatchet({
      addedFiles: [],
      changedFiles: ["src/lib/existing.ts", "src/app/setup/actions.ts"],
    });
    expect(analysis.passed).toBe(true);
    expect(analysis.reason).toBe("no-trigger");
  });

  it("does not treat a leading-space filename as a tests/ touch", () => {
    // Git -z preserves a repository-root file literally named
    // " tests/unit/fake.test.ts". Trimming would false-PASS the ratchet.
    const decoy = " tests/unit/fake.test.ts";
    expect(parseNulPaths(`${decoy}\0src/lib/new.ts\0`)).toEqual([
      decoy,
      "src/lib/new.ts",
    ]);
    expect(parseNulPaths("tests/unit/real.test.ts \0")).toEqual([
      "tests/unit/real.test.ts ",
    ]);
    const result = run(
      ["src/lib/new.ts"],
      ["src/lib/new.ts", decoy]
    );
    expect(result.passed).toBe(false);
    expect(result.testsTouched).toBe(false);
    expect(result.reason).toBe("missing-tests");
    expect(result.changedFiles).toContain(decoy);
    expect(result.changedFiles).not.toContain("tests/unit/fake.test.ts");
  });

  it("does not treat a literal-backslash filename as a tests/ touch", () => {
    // Git -z never uses `\` as a separator. A repository-root file literally
    // named tests\unit\fake.test.ts must not become tests/unit/fake.test.ts.
    const decoy = "tests\\unit\\fake.test.ts";
    expect(parseNulPaths(`${decoy}\0src/lib/new.ts\0`)).toEqual([
      decoy,
      "src/lib/new.ts",
    ]);
    expect(isTriggerPath("src\\lib\\new.ts")).toBe(false);
    const result = run(
      ["src/lib/new.ts"],
      ["src/lib/new.ts", decoy]
    );
    expect(result.passed).toBe(false);
    expect(result.testsTouched).toBe(false);
    expect(result.reason).toBe("missing-tests");
    expect(result.changedFiles).toContain(decoy);
    expect(result.changedFiles).not.toContain("tests/unit/fake.test.ts");
  });
});

describe("untestable waiver", () => {
  it("accepts a one-line PR-body justification when no tests/ file was touched", () => {
    const result = run(["src/lib/reexport.ts"], ["src/lib/reexport.ts"], [
      "Closes #1614",
      "",
      "- Test-ratchet: untestable pure re-export of existing helpers",
    ].join("\n"));
    expect(result.passed).toBe(true);
    expect(result.reason).toBe("waiver");
    expect(result.message).toContain("src/lib/reexport.ts");
  });

  it("rejects a Test-ratchet marker that is not an untestable justification", () => {
    expect(parseTestRatchetWaiver("- Test-ratchet: skip")).toEqual({
      valid: false,
      error:
        '"- Test-ratchet:" must match "untestable <reason>" (e.g. pure re-export or generated).',
    });
    const analysis = evaluateRatchet({
      addedFiles: ["src/lib/example.ts"],
      changedFiles: ["src/lib/example.ts"],
      prBody: "- Test-ratchet: skip",
    });
    expect(analysis.passed).toBe(false);
    expect(formatRatchetMessage(analysis)).toContain("untestable <reason>");
  });
});

describe("report-only CI wiring", () => {
  const workflow = readFileSync(WORKFLOW_PATH, "utf8");
  const script = readFileSync(SCRIPT_PATH, "utf8");

  it("invokes git with --diff-filter=A so modified files cannot count as added", () => {
    expect(script).toContain('"--diff-filter=A"');
    expect(GIT_DIFF_ADDED_ARGS).toContain("--diff-filter=A");
    expect(addedPathsFromDiffNameStatus("M\0src/lib/existing.ts\0")).toEqual([]);
    expect(addedPathsFromDiffNameStatus("A\0src/lib/example.ts\0")).toEqual([
      "src/lib/example.ts",
    ]);
    const result = run([], ["src/lib/existing.ts"]);
    expect(result.passed).toBe(true);
  });

  it("ships report-only: continue-on-error on the ratchet step, not blocking", () => {
    expect(workflow).toMatch(/continue-on-error:\s*true/);
    expect(workflow).toContain(
      "node scripts/check-changed-code-test-ratchet.mjs"
    );
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toMatch(/http\.https:\/\/github\.com\/\.extraheader/);
  });

  it("installs node_modules before invoking the ratchet (typescript import)", () => {
    const doc = load(workflow) as {
      jobs?: {
        "changed-code-test-ratchet"?: {
          steps?: Array<{
            name?: string;
            run?: string;
            uses?: string;
            "continue-on-error"?: boolean;
          }>;
        };
      };
    };
    const steps = doc.jobs?.["changed-code-test-ratchet"]?.steps ?? [];
    const setupIdx = steps.findIndex((step) =>
      String(step.uses ?? "").startsWith("actions/setup-node@")
    );
    const installIdx = steps.findIndex((step) =>
      /^npm ci\b/.test(String(step.run ?? "").trim())
    );
    const ratchetIdx = steps.findIndex((step) =>
      String(step.run ?? "").includes(
        "node scripts/check-changed-code-test-ratchet.mjs"
      )
    );
    expect(setupIdx).toBeGreaterThanOrEqual(0);
    expect(installIdx).toBeGreaterThan(setupIdx);
    expect(ratchetIdx).toBeGreaterThan(installIdx);
    expect(steps[installIdx]?.["continue-on-error"]).toBeFalsy();
    expect(steps[ratchetIdx]?.["continue-on-error"]).toBe(true);
  });
});
