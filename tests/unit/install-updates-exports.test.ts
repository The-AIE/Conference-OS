/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { publicSurface } from "../../scripts/check-install-updates-split.mjs";
import { missingPinnedCommits } from "../../scripts/lib/pinned-history.mjs";
import baseSurface from "../fixtures/split-base-surfaces/install-updates.json";

/**
 * Public names of src/lib/install-updates.ts at the split base c0bb334a
 * (the monolith, read before any move). Order is source order.
 * The test compares it with that blob's surface in
 * tests/fixtures/split-base-surfaces and fails if this list drifts from it.
 */
const EXPECTED_EXPORTS = [
  "GITHUB_INSTALL_PROMOTE_TOKEN_ENV",
  "GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV",
  "GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV",
  "DEFAULT_INSTALL_REPO",
  "BLESSED_RELEASE_REF",
  "FREEZE_LABEL",
  "GITHUB_COMPARE_FILES_CAP",
  "GITHUB_COMPARE_COMMITS_CAP",
  "PROMOTE_LOCK_SCOPE",
  "PROMOTE_LOCK_TTL_MS",
  "PROMOTE_LOCK_COMMITTING_SUFFIX",
  "DEPLOY_STATUS_UNKNOWN_AFTER_MS",
  "SCHEMA_CHANGE_BLOCKED_REASON",
  "SCHEMA_CHANGE_BLOCKED_MESSAGE",
  "COMPARE_INCOMPLETE_REASON",
  "NOT_PRODUCTION_REASON",
  "PROJECT_MISMATCH_REASON",
  "REF_MISMATCH_REASON",
  "NOT_FORWARD_REASON",
  "CUSTOMER_PIN_BRANCH_PATTERN",
  "InstallUpdateState",
  "ChangelogEntry",
  "DeploySnapshot",
  "InstallUpdateStatus",
  "PromoteOk",
  "PromoteFail",
  "PromoteResult",
  "PromoteActor",
  "PromoteAuditEntry",
  "PromoteAuditPort",
  "PromoteLockPort",
  "MigrationFileIndex",
  "GitHubCommit",
  "GitHubCompare",
  "GitHubPort",
  "VercelPort",
  "SchemaInspectResult",
  "InstallMapInstall",
  "InstallMap",
  "InstallIdentity",
  "InstallUpdateDeps",
  "FLOATING_TARGET_REFS",
  "isCustomerPinBranch",
  "shortSha",
  "formatSkewAge",
  "plainCommitMessage",
  "isPromoteMarkerMessage",
  "blessedEquivalentSha",
  "loadInstallMap",
  "resolveThisInstall",
  "githubTokenFromEnv",
  "PromoteBotIdentity",
  "promoteCommitIdentityFromEnv",
  "ProductionTargetCheck",
  "assertProductionInstallTarget",
  "githubRepoFromEnv",
  "isGitHubConfigured",
  "isVercelConfigured",
  "inspectPromotionSql",
  "evaluateFreezeIssues",
  "getInstallUpdateStatus",
  "PromoteInput",
  "promoteInstall",
  "existingPromotionOutcome",
  "applyPinUpdate",
  "isBlessedReleaseAncestor",
  "isStrictForwardPromotion",
  "MigrationDeltaGate",
  "evaluateMigrationDeltaGate",
  "createMemoryPromoteLock",
  "createMemoryPromoteAudit",
  "createGithubPort",
  "createVercelPort",
] as const;

// The split (#385) was cut from this commit. It is a literal, not a
// discovered base: after the split merges, a later base no longer has the
// monolith, which turned the data-subject-rights and middleware checks red.
const SPLIT_BASE_SHA = "c0bb334addb01272f5a2cf6b48731c9d8080822a";

const BARREL = path.resolve("src/lib/install-updates.ts");
const SPLIT_DIR = path.resolve("src/lib/install-updates");

function sortedUnique(names: readonly string[], label: string): string[] {
  const sorted = [...names].sort();
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index] === sorted[index - 1]) {
      throw new Error(`${label} lists ${sorted[index]} more than once`);
    }
  }
  return sorted;
}

export function assertSameNames(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  const left = sortedUnique(actual, label);
  const right = sortedUnique(expected, "checked-in list");
  if (left.join("\n") === right.join("\n")) return;
  const missing = right.filter((name) => !left.includes(name));
  const extra = left.filter((name) => !right.includes(name));
  throw new Error(
    `${label} export list drifted; missing [${missing.join(", ")}]; extra [${extra.join(", ")}]`,
  );
}

/**
 * The monolith's public surface, frozen in a fixture so a shallow clone runs
 * every check below. When the pinned commit is present (CI checks out full
 * history), the fixture is re-derived from the blob and must match it.
 */
function splitBaseSurface(): { all: string[]; values: string[]; types: string[] } {
  expect(baseSurface.sha).toBe(SPLIT_BASE_SHA);
  const frozen = { all: baseSurface.all, values: baseSurface.values, types: baseSurface.types };
  const base = gitShowBaseSource();
  if (base) {
    const derived = publicSurface(base.text, "src/lib/install-updates.ts");
    expect(frozen).toEqual({ all: derived.all, values: derived.values, types: derived.types });
  }
  return frozen;
}

function gitShowBaseSource(): { sha: string; text: string } | null {
  if (!/^[0-9a-f]{40}$/.test(SPLIT_BASE_SHA)) {
    throw new Error(`pinned base sha is not 40 hex characters: ${SPLIT_BASE_SHA}`);
  }
  // Throws under CI=true: the CI checkout has full history, so the fixture
  // must always be re-derived from the blob there.
  if (missingPinnedCommits([SPLIT_BASE_SHA]).length > 0) return null;
  let text = "";
  try {
    text = execFileSync("git", ["show", `${SPLIT_BASE_SHA}:src/lib/install-updates.ts`], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `git show ${SPLIT_BASE_SHA}:src/lib/install-updates.ts failed: ${message}`,
    );
  }
  if (!text.includes("export ")) {
    throw new Error("base file text has no exports; cannot evaluate the export list");
  }
  return { sha: SPLIT_BASE_SHA, text };
}

function barrelFiles(): string[] {
  if (!existsSync(BARREL)) {
    throw new Error("src/lib/install-updates.ts is missing; cannot evaluate exports");
  }
  const files = [BARREL];
  if (!existsSync(SPLIT_DIR)) return files;
  let entries: { name: string; isFile: () => boolean }[];
  try {
    entries = readdirSync(SPLIT_DIR, { withFileTypes: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${SPLIT_DIR}: ${message}`);
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      throw new Error(
        `${entry.name} in ${SPLIT_DIR} is not a file; cannot evaluate the module set`,
      );
    }
    if (entry.name === "index.ts") {
      throw new Error(
        "src/lib/install-updates/index.ts competes with src/lib/install-updates.ts",
      );
    }
    files.push(path.join(SPLIT_DIR, entry.name));
  }
  return files;
}

function exportedNamesFromChecker(entryFile: string): string[] {
  const configPath = ts.findConfigFile("./", ts.sys.fileExists, "tsconfig.json");
  if (!configPath) throw new Error("tsconfig.json not found; cannot evaluate exports");
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(
      `tsconfig.json unreadable: ${ts.flattenDiagnosticMessageText(read.error.messageText, "\n")}`,
    );
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath));
  const program = ts.createProgram({
    rootNames: [entryFile],
    options: { ...parsed.options, noEmit: true },
  });
  const sourceFile = program.getSourceFile(entryFile);
  if (!sourceFile) throw new Error(`checker did not load ${entryFile}`);
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(sourceFile);
  if (!symbol) throw new Error(`no module symbol for ${entryFile}; cannot evaluate exports`);
  const exported = checker.getExportsOfModule(symbol);
  if (exported.length === 0) {
    throw new Error(`checker reported no exports for ${entryFile}`);
  }
  return exported.map((item) => item.getName());
}

function assertSourceParsed(sourceFile: ts.SourceFile, fileName: string): void {
  const diagnostics = (
    sourceFile as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }
  ).parseDiagnostics;
  if (!Array.isArray(diagnostics)) {
    throw new Error(`parser reported no diagnostic list for ${fileName}; cannot evaluate syntax`);
  }
  if (diagnostics.length === 0) return;
  throw new Error(
    `cannot parse ${fileName}: ${diagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
      .join("; ")}`,
  );
}

describe("install-updates public exports", () => {
  it("matches the checked-in list to the base-sha file and the live module", async () => {
    const expected = sortedUnique(EXPECTED_EXPORTS, "checked-in list");
    const surface = splitBaseSurface();
    assertSameNames(surface.all, expected, "base file");

    expect(sortedUnique(exportedNamesFromChecker(BARREL), "checker")).toEqual(expected);

    let runtimeKeys: string[];
    try {
      runtimeKeys = Object.keys(await import("../../src/lib/install-updates"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot load install-updates: ${message}`);
    }
    const runtime = sortedUnique(runtimeKeys, "runtime");
    expect(runtime).toEqual(sortedUnique(surface.values, "base values"));
    for (const typeName of surface.types) {
      expect(runtime).not.toContain(typeName);
      expect(expected).toContain(typeName);
    }
  }, 30_000);

  it("rejects a drifted export list", () => {
    expect(() => assertSameNames(["only"], EXPECTED_EXPORTS, "fixture")).toThrow(/drifted/);
  });

  it("does not use export *", () => {
    const files = barrelFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const fileName of files) {
      const text = readFileSync(fileName, "utf8");
      if (text.length === 0) {
        throw new Error(`${fileName} is empty; cannot evaluate export syntax`);
      }
      const sourceFile = ts.createSourceFile(
        fileName,
        text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      assertSourceParsed(sourceFile, fileName);
      for (const statement of sourceFile.statements) {
        if (ts.isExportDeclaration(statement) && !statement.exportClause) {
          throw new Error(`${fileName} uses export *, which is forbidden`);
        }
      }
    }
  });

  it("fails closed when the parser omits its diagnostic list", () => {
    const sourceFile = ts.createSourceFile(
      "x.ts",
      "export const a = 1;\n",
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    delete (sourceFile as { parseDiagnostics?: unknown }).parseDiagnostics;
    expect(() => assertSourceParsed(sourceFile, "x.ts")).toThrow(/no diagnostic list/);
  });

  it("fails closed when the source does not parse", () => {
    const sourceFile = ts.createSourceFile(
      "x.ts",
      "export const = ;\n",
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    expect(() => assertSourceParsed(sourceFile, "x.ts")).toThrow(/cannot parse/);
  });
});
