/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  analyzeImmutabilityRun,
  analyzeImmutabilityWiring,
  assertImmutabilityWiring,
  LEGACY_ADVISORY_FLAG,
  LEGACY_GIT_DIFF_QUIET_SKIP,
  LEGACY_GUARD_BASE_INVOCATION,
  legacyPhraseRegexWouldReject,
} from "../../scripts/immutability-step-detector.mjs";
import {
  evaluateMigrationImmutability,
  findInPlaceMigrationEdits,
  formatMigrationImmutabilityMessages,
  isEnforceEnabled,
  isTrackedMigrationPath,
  MIGRATION_EDIT_MARKER,
  normalizeChangeType,
  parseGitNameStatusLog,
  parseMigrationEditAnnotation,
  parseMigrationEditTrailer,
  resolveEnforceMode,
  runCli,
  shouldEvaluateMigrationImmutability,
} from "../../scripts/migration-immutability-guard.mjs";
import { normalizeShellContinuations } from "../../scripts/normalize-shell-continuations.mjs";

const MIG_A = "prisma/migrations/20260815120000_feature_a/migration.sql";
const MIG_B = "prisma/migrations/20260816130000_feature_b/migration.sql";
const MIG_PRE =
  "prisma/migrations/20260801100000_preexisting/migration.sql";
const COMMIT_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const COMMIT_C = "cccccccccccccccccccccccccccccccccccccccc";

/**
 * Deliberately-broken predicate used to prove tests fail when inverted.
 * Returns true when the real detector would return false (and vice versa)
 * for the "has any violation" question.
 */
function brokenHasViolations(
  changes: Array<{ commit: string; file: string; changeType: string }>,
): boolean {
  // Inverted: treat pure adds as violations and ignore real M/D.
  return changes.some(
    (c) =>
      isTrackedMigrationPath(c.file) &&
      normalizeChangeType(c.changeType) === "A",
  );
}

describe("migration-immutability-guard (#1354)", () => {
  describe("isTrackedMigrationPath", () => {
    it("accepts migration.sql under a migration directory", () => {
      expect(isTrackedMigrationPath(MIG_A)).toBe(true);
    });

    it("rejects migration_lock.toml and non-migration paths", () => {
      expect(isTrackedMigrationPath("prisma/migrations/migration_lock.toml")).toBe(
        false,
      );
      expect(isTrackedMigrationPath("prisma/schema.prisma")).toBe(false);
      expect(isTrackedMigrationPath("src/lib/foo.ts")).toBe(false);
    });
  });

  describe("findInPlaceMigrationEdits — core detection", () => {
    it("flags migration added in commit A and modified in commit B", () => {
      const changes = [
        { commit: COMMIT_A, file: MIG_A, changeType: "A" },
        { commit: COMMIT_B, file: MIG_A, changeType: "M" },
      ];
      const violations = findInPlaceMigrationEdits(changes);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        file: MIG_A,
        changeType: "M",
        firstSeenCommit: COMMIT_A,
        violationCommit: COMMIT_B,
        reason: "edited-after-add",
      });
      // Range handling: violation commit must be B (the edit), not A (the add).
      expect(violations[0].firstSeenCommit).not.toBe(COMMIT_B);
      expect(violations[0].violationCommit).not.toBe(COMMIT_A);

      // Sensitivity check vs deliberately-broken predicate (pure-add control):
      // real detector is clean on add-only; broken predicate flags adds.
      const pureAdd = [{ commit: COMMIT_A, file: MIG_A, changeType: "A" }];
      expect(findInPlaceMigrationEdits(pureAdd)).toHaveLength(0);
      expect(brokenHasViolations(pureAdd)).toBe(true);
    });

    it("flags migration added in commit A and deleted in commit B", () => {
      const violations = findInPlaceMigrationEdits([
        { commit: COMMIT_A, file: MIG_A, changeType: "A" },
        { commit: COMMIT_B, file: MIG_A, changeType: "D" },
      ]);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        file: MIG_A,
        changeType: "D",
        firstSeenCommit: COMMIT_A,
        violationCommit: COMMIT_B,
        reason: "edited-after-add",
      });
      // Off-by-one / inverted: must not treat the add commit as the violation.
      expect(violations[0].violationCommit).toBe(COMMIT_B);
      expect(violations[0].firstSeenCommit).toBe(COMMIT_A);

      // Broken predicate disagrees on a clean pure-add control (sensitivity).
      const control = [{ commit: COMMIT_A, file: MIG_A, changeType: "A" }];
      expect(findInPlaceMigrationEdits(control)).toEqual([]);
      expect(brokenHasViolations(control)).toBe(true);
    });

    it("is clean when a migration is added and never touched again", () => {
      const pureAdd = [{ commit: COMMIT_A, file: MIG_A, changeType: "A" }];
      const violations = findInPlaceMigrationEdits(pureAdd);
      expect(violations).toEqual([]);
      // If the detection predicate were inverted to flag adds, this fails.
      expect(brokenHasViolations(pureAdd)).toBe(true);
      expect(violations.length > 0).toBe(false);
    });

    it("is clean when a migration is added then only NEW migration dirs are added", () => {
      const violations = findInPlaceMigrationEdits([
        { commit: COMMIT_A, file: MIG_A, changeType: "A" },
        { commit: COMMIT_B, file: MIG_B, changeType: "A" },
        { commit: COMMIT_C, file: "prisma/migrations/20260817140000_c/migration.sql", changeType: "A" },
      ]);
      expect(violations).toEqual([]);
      // Must not flag merely because later commits exist in the range.
      expect(
        findInPlaceMigrationEdits([
          { commit: COMMIT_A, file: MIG_A, changeType: "A" },
          { commit: COMMIT_B, file: MIG_B, changeType: "A" },
        ]),
      ).toEqual([]);
    });

    it("flags pre-existing migration (present at base, not added in PR) modified in the PR", () => {
      // No "A" in range — classic in-place edit of an already-applied migration.
      const violations = findInPlaceMigrationEdits([
        { commit: COMMIT_B, file: MIG_PRE, changeType: "M" },
      ]);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        file: MIG_PRE,
        changeType: "M",
        firstSeenCommit: null,
        violationCommit: COMMIT_B,
        reason: "pre-existing-edit",
      });
      // If range handling wrongly required a prior A, this would be empty.
      expect(violations).not.toEqual([]);

      // Broken predicate: pure M with no A → broken says clean, real says dirty.
      // This is the second sensitivity check against a deliberately-broken predicate.
      const preExistingEdit = [
        { commit: COMMIT_B, file: MIG_PRE, changeType: "M" },
      ];
      expect(brokenHasViolations(preExistingEdit)).toBe(false);
      expect(findInPlaceMigrationEdits(preExistingEdit).length > 0).toBe(true);
    });

    it("flags pre-existing migration deleted in the PR", () => {
      const violations = findInPlaceMigrationEdits([
        { commit: COMMIT_A, file: MIG_PRE, changeType: "D" },
      ]);
      expect(violations).toHaveLength(1);
      expect(violations[0].reason).toBe("pre-existing-edit");
      expect(violations[0].changeType).toBe("D");
    });

    it("does not flag non-migration paths even when modified", () => {
      expect(
        findInPlaceMigrationEdits([
          {
            commit: COMMIT_A,
            file: "prisma/schema.prisma",
            changeType: "M",
          },
          {
            commit: COMMIT_A,
            file: "prisma/migrations/migration_lock.toml",
            changeType: "M",
          },
        ]),
      ).toEqual([]);
    });
  });

  describe("annotation escape hatch", () => {
    it("suppresses violations when valid intentional annotation is present, and still names it", () => {
      const result = evaluateMigrationImmutability({
        changes: [
          { commit: COMMIT_A, file: MIG_A, changeType: "A" },
          { commit: COMMIT_B, file: MIG_A, changeType: "M" },
        ],
        prBody: `- Active-work claim: example\n- ${MIGRATION_EDIT_MARKER}: intentional #1354\n`,
        repository: "The-AIE/conference-os",
      });
      expect(result.violations).toHaveLength(1);
      expect(result.suppressed).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.annotation.valid).toBe(true);
      expect(result.annotation.issue).toBe("#1354");

      const messages = formatMigrationImmutabilityMessages(result);
      expect(messages.some((m) => m.includes(MIG_A))).toBe(true);
      expect(
        messages.some(
          (m) =>
            m.includes(MIGRATION_EDIT_MARKER) &&
            m.includes("intentional") &&
            m.includes("#1354"),
        ),
      ).toBe(true);
    });

    it("does not suppress when annotation is missing", () => {
      const result = evaluateMigrationImmutability({
        changes: [{ commit: COMMIT_A, file: MIG_PRE, changeType: "M" }],
        prBody: "- Active-work claim: example\n",
      });
      expect(result.ok).toBe(false);
      expect(result.suppressed).toBe(false);
    });

    it("rejects negated or non-exact intentional declarations (Test-integrity precedent)", () => {
      for (const value of [
        "non-intentional #1354",
        "un-intentional #1354",
        "not intentional #1354",
        "intentional-ish #1354",
        "intentional because-needed",
      ]) {
        const parsed = parseMigrationEditAnnotation(
          `- ${MIGRATION_EDIT_MARKER}: ${value}`,
        );
        expect(parsed.present).toBe(true);
        expect(parsed.valid).toBe(false);
      }
    });

    it("ignores markers inside HTML comments", () => {
      const parsed = parseMigrationEditAnnotation(
        `<!--\n- ${MIGRATION_EDIT_MARKER}: intentional #1354\n-->`,
      );
      expect(parsed.present).toBe(false);
    });

    it("accepts commit-trailer form Migration-edit: intentional #N", () => {
      const trailer = parseMigrationEditTrailer(
        `Fix draft migration\n\nMigration-edit: intentional #1354\nSigned-off-by: A <a@b.c>\n`,
      );
      expect(trailer.valid).toBe(true);
      expect(trailer.issue).toBe("#1354");

      const result = evaluateMigrationImmutability({
        changes: [{ commit: COMMIT_A, file: MIG_PRE, changeType: "M" }],
        prBody: "",
        commitMessages: [
          "wip\n\nMigration-edit: intentional #1354\n",
        ],
      });
      expect(result.suppressed).toBe(true);
      expect(result.ok).toBe(true);
    });
  });

  describe("parseGitNameStatusLog", () => {
    it("parses reverse name-status log into chronological change entries", () => {
      const log = [
        COMMIT_A,
        `A\t${MIG_A}`,
        "",
        COMMIT_B,
        `M\t${MIG_A}`,
        `A\t${MIG_B}`,
        "",
      ].join("\n");
      const changes = parseGitNameStatusLog(log);
      expect(changes).toEqual([
        { commit: COMMIT_A, file: MIG_A, changeType: "A" },
        { commit: COMMIT_B, file: MIG_A, changeType: "M" },
        { commit: COMMIT_B, file: MIG_B, changeType: "A" },
      ]);
      expect(findInPlaceMigrationEdits(changes)).toHaveLength(1);
    });

    it("parses renames with old and new paths", () => {
      const log = [
        COMMIT_A,
        `R100\t${MIG_A}\t${MIG_B}`,
      ].join("\n");
      const changes = parseGitNameStatusLog(log);
      expect(changes[0]).toMatchObject({
        commit: COMMIT_A,
        file: MIG_A,
        changeType: "R",
        newFile: MIG_B,
      });
      expect(findInPlaceMigrationEdits(changes)).toHaveLength(1);
    });
  });

  describe("isEnforceEnabled / advisory default", () => {
    it("defaults to advisory (not enforce) for empty/falsey values", () => {
      expect(isEnforceEnabled(undefined)).toBe(false);
      expect(isEnforceEnabled("")).toBe(false);
      expect(isEnforceEnabled("0")).toBe(false);
      expect(isEnforceEnabled("false")).toBe(false);
    });

    it("accepts 1/true/yes/on", () => {
      expect(isEnforceEnabled("1")).toBe(true);
      expect(isEnforceEnabled("true")).toBe(true);
      expect(isEnforceEnabled("yes")).toBe(true);
      expect(isEnforceEnabled("on")).toBe(true);
    });
  });

  describe("resolveEnforceMode — flag/env precedence", () => {
    it("defaults to advisory with no flags and no env", () => {
      expect(resolveEnforceMode({})).toBe(false);
      expect(resolveEnforceMode({ advisoryFlag: true })).toBe(false);
    });

    it("enables enforcement from the env var alone (the intended CI control)", () => {
      expect(resolveEnforceMode({ envValue: "1" })).toBe(true);
    });

    it("--enforce wins over everything, including --advisory", () => {
      expect(
        resolveEnforceMode({
          enforceFlag: true,
          advisoryFlag: true,
          envValue: undefined,
        }),
      ).toBe(true);
      expect(
        resolveEnforceMode({
          enforceFlag: true,
          advisoryFlag: true,
          envValue: "1",
        }),
      ).toBe(true);
    });

    it("--advisory does not defeat MIGRATION_IMMUTABILITY_ENFORCE=1", () => {
      // This is the trap: workflow used to pass --advisory, which overwrote
      // the env var. Uncommenting ENFORCE would have looked enforcing and
      // silently stayed advisory.
      expect(
        resolveEnforceMode({
          advisoryFlag: true,
          envValue: "1",
        }),
      ).toBe(true);
    });
  });

  describe("shouldEvaluateMigrationImmutability — history, not end-state tree", () => {
    /**
     * Approximates the old YAML `git diff --quiet` skip: net path presence
     * after A/D/R cancels. Add-then-delete is quiet here; that is the bypass.
     */
    function brokenEndStateApplicability(
      changes: Array<{
        file: string;
        changeType: string;
        newFile?: string | null;
      }>,
    ): boolean {
      const net = new Map<string, number>();
      for (const entry of changes) {
        const type = normalizeChangeType(entry.changeType);
        if (type === "A" || type === "C") {
          net.set(entry.file, (net.get(entry.file) ?? 0) + 1);
        } else if (type === "D") {
          net.set(entry.file, (net.get(entry.file) ?? 0) - 1);
        } else if (type === "R") {
          net.set(entry.file, (net.get(entry.file) ?? 0) - 1);
          if (entry.newFile) {
            net.set(entry.newFile, (net.get(entry.newFile) ?? 0) + 1);
          }
        }
      }
      return ![...net.values()].every((n) => n === 0);
    }

    it("still evaluates and flags add-then-delete history when the end-state tree is net-zero", () => {
      const log = [COMMIT_A, `A\t${MIG_A}`, "", COMMIT_B, `D\t${MIG_A}`, ""].join(
        "\n",
      );
      const changes = parseGitNameStatusLog(log);

      // End-state of this range is empty — the old YAML precheck would skip.
      expect(brokenEndStateApplicability(changes)).toBe(false);
      expect(shouldEvaluateMigrationImmutability(changes)).toBe(true);

      const result = evaluateMigrationImmutability({ changes });
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0]).toMatchObject({
        file: MIG_A,
        changeType: "D",
        firstSeenCommit: COMMIT_A,
        violationCommit: COMMIT_B,
        reason: "edited-after-add",
      });
    });

    it("still evaluates and flags pre-existing edit-then-revert (net-zero presence)", () => {
      const changes = [
        { commit: COMMIT_A, file: MIG_PRE, changeType: "M" },
        { commit: COMMIT_B, file: MIG_PRE, changeType: "M" },
      ];
      // Presence-only end-state is quiet (M does not add/remove a path).
      expect(brokenEndStateApplicability(changes)).toBe(false);
      expect(shouldEvaluateMigrationImmutability(changes)).toBe(true);
      expect(findInPlaceMigrationEdits(changes).length).toBeGreaterThan(0);
    });

    it("is not applicable when history has no tracked migration events", () => {
      expect(shouldEvaluateMigrationImmutability([])).toBe(false);
      expect(
        shouldEvaluateMigrationImmutability([
          { file: "prisma/schema.prisma", changeType: "M" },
        ]),
      ).toBe(false);
    });
  });

  describe("runCli — wired path (no end-state skip; switch precedence)", () => {
    const addThenDelete = [
      { commit: COMMIT_A, file: MIG_A, changeType: "A" },
      { commit: COMMIT_B, file: MIG_A, changeType: "D" },
    ];
    const collectNetZero = () => ({
      changes: addThenDelete,
      commitMessages: [] as string[],
      range: "base..HEAD",
    });

    function withCapturedIo(fn: () => number): { code: number; out: string } {
      const chunks: string[] = [];
      const log = (...args: unknown[]) => {
        chunks.push(args.map(String).join(" "));
      };
      const origLog = console.log;
      const origErr = console.error;
      console.log = log;
      console.error = log;
      try {
        const code = fn();
        return { code, out: chunks.join("\n") };
      } finally {
        console.log = origLog;
        console.error = origErr;
      }
    }

    it("evaluates add-then-delete (net-zero tree) and reports the violation in advisory mode", () => {
      const { code, out } = withCapturedIo(() =>
        runCli(["--base", "deadbeef"], {}, {
          collectMigrationChangesFromGit: collectNetZero,
        }),
      );
      expect(code).toBe(0);
      expect(out).toMatch(/violations=1/);
      expect(out).toMatch(/ADVISORY/);
      expect(out).toContain(MIG_A);
    });

    it("fails on that same net-zero history when MIGRATION_IMMUTABILITY_ENFORCE=1", () => {
      const { code, out } = withCapturedIo(() =>
        runCli(
          ["--base", "deadbeef"],
          { MIGRATION_IMMUTABILITY_ENFORCE: "1" },
          { collectMigrationChangesFromGit: collectNetZero },
        ),
      );
      expect(code).toBe(1);
      expect(out).toMatch(/ENFORCING/);
    });

    it("--advisory does not keep the CLI advisory when the env var is set", () => {
      const { code } = withCapturedIo(() =>
        runCli(
          ["--base", "deadbeef", "--advisory"],
          { MIGRATION_IMMUTABILITY_ENFORCE: "1" },
          { collectMigrationChangesFromGit: collectNetZero },
        ),
      );
      expect(code).toBe(1);
    });
  });

  describe("normalizeShellContinuations (#1527)", () => {
    it("joins if git diff \\ / --quiet to one space and matches the skip regex", () => {
      const input = "if git diff \\\n  --quiet; then echo skip; fi";
      const out = normalizeShellContinuations(input);
      expect(out).toBe("if git diff --quiet; then echo skip; fi");
      expect(out).toMatch(/if\s+git diff --quiet/);
    });

    it("consumes trailing spaces before the backslash", () => {
      const input = "if git diff   \\\n\t--quiet; then echo skip; fi";
      expect(normalizeShellContinuations(input)).toBe(
        "if git diff --quiet; then echo skip; fi",
      );
    });

    it("joins CRLF continuations", () => {
      const input = "if git diff \\\r\n  --quiet; then echo skip; fi";
      expect(normalizeShellContinuations(input)).toBe(
        "if git diff --quiet; then echo skip; fi",
      );
    });

    it("joins multiple continuations in one command", () => {
      const input =
        'node scripts/migration-immutability-guard.mjs \\\n  --base "$BASE" \\\n  --advisory';
      expect(normalizeShellContinuations(input)).toBe(
        'node scripts/migration-immutability-guard.mjs --base "$BASE" --advisory',
      );
    });

    it("leaves a backslash not followed by a newline alone", () => {
      const input = "grep '\\'";
      expect(normalizeShellContinuations(input)).toBe("grep '\\'");
    });

    it("does not insert a space when neither side of the continuation had whitespace", () => {
      const input =
        'node scripts/migration-immutability-guard.mjs\\\n--base "$BASE_SHA"';
      const out = normalizeShellContinuations(input);
      expect(out).toBe(
        'node scripts/migration-immutability-guard.mjs--base "$BASE_SHA"',
      );
      expect(out).not.toMatch(
        /node scripts\/migration-immutability-guard\.mjs --base/,
      );
    });
  });

  describe("workflow wiring contract (#1354)", () => {
    const workflowPath = resolve(
      process.cwd(),
      ".github/workflows/schema-migration-guard.yml",
    );
    const yml = readFileSync(workflowPath, "utf8");
    const fixturesDir = resolve(
      process.cwd(),
      "tests/fixtures/workflow-contract-1522",
    );

    type GuardStep = { name?: string; run?: string; if?: unknown };
    type GuardJob = { steps?: GuardStep[]; if?: unknown };
    type GuardDoc = { jobs?: Record<string, GuardJob> };

    function immutabilityStep(doc: GuardDoc): GuardStep {
      const job = doc.jobs?.["schema-migration-guard"];
      expect(job, "missing schema-migration-guard job").toBeTruthy();
      const step = job?.steps?.find(
        (entry) =>
          entry.name ===
          "Advisory — migration file immutability within PR history",
      );
      expect(step, "missing immutability step").toBeTruthy();
      return step as GuardStep;
    }

    function loadFixture(name: string): GuardDoc {
      return load(readFileSync(join(fixturesDir, name), "utf8")) as GuardDoc;
    }

    it("always invokes the guard (no end-state git-diff skip) and omits --advisory", () => {
      const result = assertImmutabilityWiring(load(yml) as GuardDoc);
      expect(result.ok).toBe(true);
      expect(result.guard?.argv).toEqual([
        "node",
        "scripts/migration-immutability-guard.mjs",
        "--base",
        "<opaque>",
      ]);
    });

    it("rejects #1522 fixtures that decoy-select or hard-disable the immutability step", () => {
      const decoyYaml = readFileSync(
        join(fixturesDir, "mi1-decoy-comment.yml"),
        "utf8",
      );
      const start = decoyYaml.indexOf(
        "Advisory — migration file immutability within PR history",
      );
      expect(start).toBeGreaterThan(-1);
      const rest = decoyYaml.slice(start);
      const nextJob = rest.search(/\n  [a-zA-Z0-9_-]+:/);
      const heuristic = nextJob === -1 ? rest : rest.slice(0, nextJob);
      expect(heuristic).toMatch(
        /node scripts\/migration-immutability-guard\.mjs --base/,
      );
      expect(heuristic).not.toMatch(/if: false/);

      expect(() =>
        assertImmutabilityWiring(load(decoyYaml) as GuardDoc),
      ).toThrow(/must have no if/);

      expect(() =>
        assertImmutabilityWiring(
          load(readFileSync(join(fixturesDir, "mi1-hard-disable.yml"), "utf8")) as GuardDoc,
        ),
      ).toThrow(/must have no if/);

      expect(() =>
        assertImmutabilityWiring(
          load(readFileSync(join(fixturesDir, "mi1-job-disabled.yml"), "utf8")) as GuardDoc,
        ),
      ).toThrow(/must have no if/);
    });

    it("rejects a job-level if: that skips schema-migration-guard", () => {
      expect(() =>
        assertImmutabilityWiring(
          load(readFileSync(join(fixturesDir, "mi1-job-disabled.yml"), "utf8")) as GuardDoc,
        ),
      ).toThrow(/must have no if/);
    });

    it("rejects a continued if git diff --quiet skip (#1527)", () => {
      const doc = load(
        readFileSync(join(fixturesDir, "mi1-continued-git-diff-quiet.yml"), "utf8"),
      ) as GuardDoc;
      const job = doc.jobs?.["schema-migration-guard"];
      expect(job, "missing schema-migration-guard job").toBeTruthy();
      expect(
        Object.hasOwn(job as object, "if"),
        "fixture must not fail via a job-level if:",
      ).toBe(false);
      const step = immutabilityStep(doc);
      expect(
        Object.hasOwn(step, "if"),
        "fixture must not fail via a step-level if:",
      ).toBe(false);
      const run = normalizeShellContinuations(String(step.run ?? ""));
      expect(run).toMatch(LEGACY_GUARD_BASE_INVOCATION);
      expect(run).toMatch(LEGACY_GIT_DIFF_QUIET_SKIP);
      expect(() => assertImmutabilityWiring(doc)).toThrow(/git diff --quiet/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects a continued --advisory flag (#1527)", () => {
      const doc = load(
        readFileSync(join(fixturesDir, "mi1-continued-advisory.yml"), "utf8"),
      ) as GuardDoc;
      const job = doc.jobs?.["schema-migration-guard"];
      expect(job, "missing schema-migration-guard job").toBeTruthy();
      expect(
        Object.hasOwn(job as object, "if"),
        "fixture must not fail via a job-level if:",
      ).toBe(false);
      const step = immutabilityStep(doc);
      expect(
        Object.hasOwn(step, "if"),
        "fixture must not fail via a step-level if:",
      ).toBe(false);
      const run = normalizeShellContinuations(String(step.run ?? ""));
      expect(run).toMatch(LEGACY_GUARD_BASE_INVOCATION);
      expect(run).toMatch(LEGACY_ADVISORY_FLAG);
      expect(() => assertImmutabilityWiring(doc)).toThrow(/--advisory/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects a continued --base glued without whitespace (#1527)", () => {
      const doc = load(
        readFileSync(join(fixturesDir, "mi1-continued-no-ws-base.yml"), "utf8"),
      ) as GuardDoc;
      const job = doc.jobs?.["schema-migration-guard"];
      expect(job, "missing schema-migration-guard job").toBeTruthy();
      expect(
        Object.hasOwn(job as object, "if"),
        "fixture must not fail via a job-level if:",
      ).toBe(false);
      const step = immutabilityStep(doc);
      expect(
        Object.hasOwn(step, "if"),
        "fixture must not fail via a step-level if:",
      ).toBe(false);
      const run = normalizeShellContinuations(String(step.run ?? ""));
      expect(run.trimEnd()).toBe(
        'node scripts/migration-immutability-guard.mjs--base "$BASE_SHA"',
      );
      expect(run).not.toMatch(LEGACY_GUARD_BASE_INVOCATION);
      expect(() => assertImmutabilityWiring(doc)).toThrow(/mjs --base/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("re-runs on pull_request edited so annotation changes retrigger the sensor", () => {
      const typesMatch = yml.match(
        /pull_request:\s*\n(?:[ \t]+[^\n]+\n)*?[ \t]+types:\s*\[([^\]]+)\]/,
      );
      expect(typesMatch).not.toBeNull();
      const types = typesMatch![1];
      expect(types).toMatch(/\bedited\b/);
    });

    it("rejects quoted assembly of --advisory (#1540)", () => {
      const doc = loadFixture("mi1-quoted-advisory.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/--advisory/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects quoted assembly of a git diff --quiet skip (#1540)", () => {
      const doc = loadFixture("mi1-quoted-git-diff-quiet.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/git diff --quiet/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects eval wrapping the guard (#1540)", () => {
      const doc = loadFixture("mi1-eval.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/eval/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects bash -c wrapping the guard (#1540)", () => {
      const doc = loadFixture("mi1-bash-c.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/bash -c/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects an extra-argv wrapper around the guard (#1540)", () => {
      const doc = loadFixture("mi1-extra-argv.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/extra-argv/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects || true short-circuit around the guard (#1540)", () => {
      const doc = loadFixture("mi1-or-true.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/\|\| true/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects && exit 0 short-circuit around the guard (#1540)", () => {
      const doc = loadFixture("mi1-and-exit-0.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/&& exit 0/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects && echo short-circuit around the guard (#1568)", () => {
      const doc = loadFixture("mi1-and-echo.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/&& exit 0/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects && echo then later exit 0 short-circuit around the guard (#1568)", () => {
      const doc = loadFixture("mi1-and-echo-then-exit0.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/&& exit 0/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects && printf short-circuit around the guard (#1568)", () => {
      const doc = loadFixture("mi1-and-printf.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/&& exit 0/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects variable indirection of --quiet skip (#1540)", () => {
      const doc = loadFixture("mi1-var-skip.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/git diff --quiet/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects variable indirection of --advisory (#1540)", () => {
      const doc = loadFixture("mi1-var-advisory.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/--advisory/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects ${{ }} interpolation that could expand to --advisory or a skip (#1540)", () => {
      const doc = loadFixture("mi1-interpolation.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/\$\{\{ \}\}/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects a job-level continue-on-error on schema-migration-guard (#1540 round-2 finding)", () => {
      const doc = loadFixture("mi1-job-continue-on-error.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/continue-on-error/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects a step-level continue-on-error on the immutability step (#1540 round-2 finding)", () => {
      const doc = loadFixture("mi1-step-continue-on-error.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/continue-on-error/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects ! negating the guard's exit status (#1540 round-3 finding)", () => {
      const doc = loadFixture("mi1-negated-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/negated with !/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects ! negating an if-block that runs the guard (#1540 round-4 finding)", () => {
      const doc = loadFixture("mi1-negated-if-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/negated with !/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects ! negating an if whose CONDITION is the guard (#1540 round-5 finding)", () => {
      const doc = loadFixture("mi1-negated-if-cond-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/negated with !/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects ! negating a guard invoked via a variable assigned earlier in the same block (#1540 round-6 finding)", () => {
      const doc = loadFixture("mi1-negated-if-var-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/negated with !/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects || true short-circuit even when the recovery command reassigns the guard's own variable (#1540 round-7 finding)", () => {
      const doc = loadFixture("mi1-right-side-contaminates-left.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/short-circuited with \|\| true/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects true || guard (guard is not on a guaranteed-to-execute path) (#1568)", () => {
      const doc = loadFixture("mi1-true-or-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(
        /must invoke node scripts\/migration-immutability-guard\.mjs --base/,
      );
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects if false; then guard; fi (then-body is not credited) (#1568)", () => {
      const doc = loadFixture("mi1-if-false-then-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(
        /must invoke node scripts\/migration-immutability-guard\.mjs --base/,
      );
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects false && guard (&& right is not credited) (#1568)", () => {
      const doc = loadFixture("mi1-false-and-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(
        /must invoke node scripts\/migration-immutability-guard\.mjs --base/,
      );
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects guard || echo ignored (|| laundering, not an echo allow-list) (#1568)", () => {
      const doc = loadFixture("mi1-or-echo.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/short-circuited with \|\| true/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects guard || printf (|| laundering, not a printf allow-list) (#1568)", () => {
      const doc = loadFixture("mi1-or-printf.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/short-circuited with \|\| true/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects if guard; then :; fi (if-condition does not fail the step) (#1568)", () => {
      const doc = loadFixture("mi1-if-cond-guard.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(
        /short-circuited as an if\/elif condition/,
      );
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects unquoted --base $BASE_SHA field-splitting that smuggles --advisory (#1568)", () => {
      const doc = loadFixture("mi1-unquoted-param-split.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/--advisory/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects unquoted --base $(printf ...) field-splitting that smuggles --advisory (#1568)", () => {
      const doc = loadFixture("mi1-unquoted-subst-split.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/--advisory|field-split/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects unquoted --base $(./printf ...) from an untrusted path (#1568)", () => {
      const doc = loadFixture("mi1-unquoted-path-printf-subst.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(
        /unanalyzable|command substitution|field-split/,
      );
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("still models bare printf '%s' LITERAL in a quoted command substitution (#1568)", () => {
      const doc = loadFixture("mi1-quoted-printf-subst.yml");
      const result = analyzeImmutabilityWiring(doc);
      expect(result.ok).toBe(true);
      expect(result.guard?.argv).toEqual([
        "node",
        "scripts/migration-immutability-guard.mjs",
        "--base",
        "deadbeef",
      ]);
    });

    it("does not field-split a quoted --base \"$BASE_SHA\" expansion containing spaces (#1568)", () => {
      const doc = loadFixture("mi1-quoted-param-no-split.yml");
      const result = analyzeImmutabilityWiring(doc);
      expect(result.ok).toBe(true);
      expect(result.guard?.argv).toEqual([
        "node",
        "scripts/migration-immutability-guard.mjs",
        "--base",
        "deadbeef --advisory",
      ]);
    });

    it("rejects set +e followed by a trailing unconditional exit 0 (#1568)", () => {
      const doc = loadFixture("mi1-set-plus-e-exit-0.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/set \+e/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects true && set +e followed by a trailing unconditional exit 0 (#1568)", () => {
      const doc = loadFixture("mi1-true-and-set-plus-e.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/set \+e/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects builtin set +e followed by a trailing unconditional exit 0 (#1568)", () => {
      const doc = loadFixture("mi1-builtin-set-plus-e.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/set \+e/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects nested builtin builtin set +e followed by a trailing unconditional exit 0 (#1568)", () => {
      const doc = loadFixture("mi1-nested-builtin-set-plus-e.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/set \+e/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects set +e when a later false && set -e cannot actually re-enable it (#1568)", () => {
      const doc = loadFixture("mi1-and-set-minus-e-skipped.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/set \+e/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects builtin command set +e as an extra-argv wrapper (#1568)", () => {
      const doc = loadFixture("mi1-builtin-command-set-plus-e.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/extra-argv/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects builtin eval wrapping set +e (#1568)", () => {
      const doc = loadFixture("mi1-builtin-eval.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/eval/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects set +e / builtin node .../ exit 0 via the orthogonal errexit check, even though builtin node is itself misclassified (#1568, tracked non-blocking in #1573)", () => {
      const doc = loadFixture("mi1-set-plus-e-builtin-node-exit0.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/set \+e/);
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("rejects prefix assignment that does not affect the same command's argv (#1568)", () => {
      const doc = loadFixture("mi1-prefix-assign-argv.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(
        /extra node argv without scripts\/migration-immutability-guard\.mjs/,
      );
      expect(() => assertImmutabilityWiring(doc)).not.toThrow(
        /must have no if|missing immutability step|YAMLException/,
      );
    });

    it("old phrase-regex lets structural evasions through (mutation proof #1540)", () => {
      const cases = [
        "mi1-quoted-advisory.yml",
        "mi1-quoted-git-diff-quiet.yml",
        "mi1-eval.yml",
        "mi1-bash-c.yml",
        "mi1-extra-argv.yml",
        "mi1-or-true.yml",
        "mi1-and-exit-0.yml",
        "mi1-and-echo.yml",
        "mi1-and-echo-then-exit0.yml",
        "mi1-and-printf.yml",
        "mi1-var-skip.yml",
        "mi1-var-advisory.yml",
        "mi1-interpolation.yml",
        "mi1-job-continue-on-error.yml",
        "mi1-step-continue-on-error.yml",
        "mi1-negated-guard.yml",
        "mi1-negated-if-guard.yml",
        "mi1-negated-if-cond-guard.yml",
        "mi1-true-or-guard.yml",
        "mi1-if-false-then-guard.yml",
        "mi1-false-and-guard.yml",
        "mi1-or-echo.yml",
        "mi1-or-printf.yml",
        "mi1-if-cond-guard.yml",
        "mi1-unquoted-param-split.yml",
        "mi1-unquoted-subst-split.yml",
        "mi1-unquoted-path-printf-subst.yml",
        "mi1-set-plus-e-exit-0.yml",
        "mi1-true-and-set-plus-e.yml",
        "mi1-builtin-set-plus-e.yml",
        "mi1-nested-builtin-set-plus-e.yml",
        "mi1-and-set-minus-e-skipped.yml",
        "mi1-builtin-command-set-plus-e.yml",
        "mi1-builtin-eval.yml",
        "mi1-set-plus-e-builtin-node-exit0.yml",
        "mi1-prefix-assign-argv.yml",
      ];
      const letThrough: string[] = [];
      for (const name of cases) {
        const run = String(immutabilityStep(loadFixture(name)).run ?? "");
        if (!legacyPhraseRegexWouldReject(run)) {
          letThrough.push(name);
          expect(() => assertImmutabilityWiring(loadFixture(name))).toThrow();
        }
      }
      expect(letThrough.length).toBeGreaterThan(0);
      expect(letThrough).toEqual(cases);

      const correct = analyzeImmutabilityRun(
        'node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"',
      );
      expect(correct.ok).toBe(true);
      expect(
        legacyPhraseRegexWouldReject(
          'node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"',
        ),
      ).toBe(false);

      const live = analyzeImmutabilityWiring(load(yml) as GuardDoc);
      expect(live.ok).toBe(true);
    });
  });

  describe("formatMigrationImmutabilityMessages", () => {
    it("names the file and corrective action for pre-existing edits", () => {
      const result = evaluateMigrationImmutability({
        changes: [{ commit: COMMIT_A, file: MIG_PRE, changeType: "M" }],
      });
      const lines = formatMigrationImmutabilityMessages(result);
      expect(lines.some((l) => l.includes(MIG_PRE))).toBe(true);
      expect(lines.some((l) => /forward migration|follow-up migration/i.test(l))).toBe(
        true,
      );
      expect(lines.some((l) => l.includes(MIGRATION_EDIT_MARKER))).toBe(true);
    });
  });
});
