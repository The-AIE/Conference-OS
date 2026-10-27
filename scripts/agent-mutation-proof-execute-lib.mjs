/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Advisory mutation-proof executor (#1487).
 *
 * This is option 3: an untrusted head-side runner. It reports whether the
 * named test is capable of failing when changed guard lines are broken. It
 * does not prove a guard is correct. Blocking mode needs a trusted-base
 * runner or an artifact-plus-re-derive step.
 *
 * Unwrap operator: `return f(x)` → `return x` for a unary call whose callee
 * is not `x`. Misses multi-arg validators and method-call forms.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import {
  isGuardSensorFile,
  loadComparison,
  parseQualityMetadata,
  pathsFromDiffNameStatus,
} from "./agent-quality-sensors-lib.mjs";

export const EXECUTE_CLI_PATH = "scripts/agent-mutation-proof-execute.mjs";
export const EXECUTE_LIB_PATH = "scripts/agent-mutation-proof-execute-lib.mjs";
export const EXECUTE_WORKFLOW_PATH =
  ".github/workflows/agent-mutation-proof-execute.yml";
export const EXECUTE_JOB_NAME = "Mutation-proof execute (advisory)";
export const RESULT_JSON_NAME = "mutation-proof-result.json";

export const OPERATOR_BOOLEAN_LITERAL_INVERSION =
  "boolean-literal-inversion";
export const OPERATOR_UNWRAP_VALIDATED_RETURN = "unwrap-validated-return";
export const OPERATOR_DELETE_THROW = "delete-throw";
export const OPERATOR_NEGATE_CONDITION = "negate-condition";

export const OPERATORS = Object.freeze([
  OPERATOR_BOOLEAN_LITERAL_INVERSION,
  OPERATOR_UNWRAP_VALIDATED_RETURN,
  OPERATOR_DELETE_THROW,
  OPERATOR_NEGATE_CONDITION,
]);

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/i;
const TEST_FILENAME = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/i;
const VITEST_UNIT = /^tests\/unit\/.+\.test\.ts$/;
const VITEST_SPEC = /^tests\/spec\/.+\.spec\.ts$/;
const NODE_TEST_SCRIPT = /^scripts\/[^/]+\.test\.mjs$/;
const DEFAULT_MUTANT_TIMEOUT_MS = 180_000;
const ASSERTION_FAILURE = /AssertionError|ERR_ASSERTION/;

/**
 * Hard cap on executed mutants (#1521 finding 1).
 *
 * PR #1520's advisory run produced 122 mutants in 10m00s (~4.92s each)
 * against `timeout-minutes: 20`. 150 mutants is ~12.3 min of execute
 * time — inside the budget with setup/baseline headroom, and still
 * fully covers a #1520-sized run. Override with MUTATION_PROOF_MUTANT_CAP
 * (tests); a non-positive or non-numeric value falls back to this default.
 */
export const DEFAULT_MUTANT_CAP = 150;

export const ERROR_REASONS = Object.freeze([
  "missing-test",
  "uncollected-test",
  "red-baseline",
  "no-mutants",
  "parse-failed",
  "restore-failed",
  "flake-disagreement",
  "dirty-working-tree",
]);

function normalizeRepoPath(path) {
  return String(path).replaceAll("\\", "/").replace(/^\.\//, "");
}

function isTestPath(path) {
  const normalized = normalizeRepoPath(path);
  const base = normalized.split("/").pop() ?? "";
  return (
    normalized === "tests" ||
    normalized.startsWith("tests/") ||
    TEST_FILENAME.test(base)
  );
}

function scriptKindForPath(path) {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isJsSource(path) {
  return /\.[cm]?js$/i.test(path);
}

/**
 * Mutation subjects are changed JS/TS non-test guard/sensor source.
 * YAML workflows and enforcement-chain test files fire the marker gate
 * but are not mutable AST.
 */
export function isMutationSubjectFile(path) {
  const normalized = normalizeRepoPath(path);
  if (!SOURCE_EXTENSION.test(normalized)) return false;
  if (isTestPath(normalized)) return false;
  return isGuardSensorFile(normalized);
}

export function testDispatcher(testPath) {
  const normalized = normalizeRepoPath(testPath);
  if (VITEST_UNIT.test(normalized) || VITEST_SPEC.test(normalized)) {
    return "vitest";
  }
  if (NODE_TEST_SCRIPT.test(normalized)) return "node-test";
  return null;
}

function lineOf(node, sourceFile) {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}

export function nodeInChangedRanges(line, ranges) {
  return ranges.some(
    (range) => line >= range.start && line <= range.end
  );
}

export function sourceHasParseErrors(source, filePath) {
  const result = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      allowJs: true,
    },
    reportDiagnostics: true,
    fileName: filePath,
  });
  return (result.diagnostics ?? []).some(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error
  );
}

function splice(source, start, end, replacement) {
  return source.slice(0, start) + replacement + source.slice(end);
}

function addMutant(mutants, source, filePath, operator, node, replacement) {
  const start = node.getStart();
  const end = node.getEnd();
  const original = source.slice(start, end);
  if (original === replacement) return;
  const next = splice(source, start, end, replacement);
  if (sourceHasParseErrors(next, filePath)) return;
  mutants.push({
    operator,
    path: filePath,
    line: lineOf(node, node.getSourceFile()),
    start,
    end,
    source: next,
  });
}

/**
 * Parse-preserving AST operators. String literals and comments are not
 * mutation sites.
 */
export function generateMutants(
  source,
  filePath,
  ranges,
  enabledOperators = OPERATORS
) {
  const enabled = new Set(enabledOperators);
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(filePath)
  );
  const mutants = [];

  function visit(node) {
    const inRange = nodeInChangedRanges(lineOf(node, sourceFile), ranges);

    if (
      inRange &&
      ts.isReturnStatement(node) &&
      node.expression &&
      enabled.has(OPERATOR_BOOLEAN_LITERAL_INVERSION) &&
      (node.expression.kind === ts.SyntaxKind.TrueKeyword ||
        node.expression.kind === ts.SyntaxKind.FalseKeyword)
    ) {
      const replacement =
        node.expression.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true";
      addMutant(
        mutants,
        source,
        filePath,
        OPERATOR_BOOLEAN_LITERAL_INVERSION,
        node.expression,
        replacement
      );
    }

    if (
      inRange &&
      ts.isReturnStatement(node) &&
      node.expression &&
      enabled.has(OPERATOR_UNWRAP_VALIDATED_RETURN) &&
      ts.isCallExpression(node.expression) &&
      !node.expression.questionDotToken &&
      node.expression.arguments.length === 1 &&
      ts.isIdentifier(node.expression.expression)
    ) {
      const callee = node.expression.expression;
      const argument = node.expression.arguments[0];
      const calleeIsArg =
        ts.isIdentifier(argument) && argument.text === callee.text;
      if (!calleeIsArg) {
        addMutant(
          mutants,
          source,
          filePath,
          OPERATOR_UNWRAP_VALIDATED_RETURN,
          node.expression,
          argument.getText(sourceFile)
        );
      }
    }

    if (
      inRange &&
      ts.isThrowStatement(node) &&
      enabled.has(OPERATOR_DELETE_THROW)
    ) {
      addMutant(
        mutants,
        source,
        filePath,
        OPERATOR_DELETE_THROW,
        node,
        ";"
      );
    }

    if (
      inRange &&
      enabled.has(OPERATOR_NEGATE_CONDITION) &&
      ts.isIfStatement(node)
    ) {
      addMutant(
        mutants,
        source,
        filePath,
        OPERATOR_NEGATE_CONDITION,
        node.expression,
        `!(${node.expression.getText(sourceFile)})`
      );
    }

    if (
      inRange &&
      enabled.has(OPERATOR_NEGATE_CONDITION) &&
      ts.isConditionalExpression(node)
    ) {
      addMutant(
        mutants,
        source,
        filePath,
        OPERATOR_NEGATE_CONDITION,
        node.condition,
        `!(${node.condition.getText(sourceFile)})`
      );
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return mutants;
}

/**
 * Parse `git diff -U0` (no context) into per-file new-side line ranges.
 * Feeds a real unified diff; this is not a line-array API.
 */
export function changedLineRangesFromUnifiedDiff(diffText) {
  const files = [];
  let current = null;

  const finish = () => {
    if (current) files.push(current);
    current = null;
  };

  for (const rawLine of String(diffText).split(/\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      finish();
      current = {
        oldPath: null,
        newPath: null,
        renamed: false,
        ranges: [],
      };
      continue;
    }
    if (!current) continue;
    if (rawLine.startsWith("rename from ")) {
      current.renamed = true;
      current.oldPath = rawLine.slice("rename from ".length);
    } else if (rawLine.startsWith("rename to ")) {
      current.newPath = rawLine.slice("rename to ".length);
      current.renamed = true;
    } else if (rawLine.startsWith("--- ")) {
      const spec = rawLine.slice(4).trim();
      if (spec !== "/dev/null") {
        current.oldPath = spec.replace(/^a\//, "");
      }
    } else if (rawLine.startsWith("+++ ")) {
      const spec = rawLine.slice(4).trim();
      if (spec !== "/dev/null") {
        current.newPath = spec.replace(/^b\//, "");
      }
    } else {
      const hunk = rawLine.match(
        /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
      );
      if (hunk) {
        const newStart = Number(hunk[3]);
        const newCount = hunk[4] === undefined ? 1 : Number(hunk[4]);
        if (newCount > 0) {
          current.ranges.push({
            start: newStart,
            end: newStart + newCount - 1,
          });
        }
      }
    }
  }
  finish();
  return files.map((file) => ({
    path: file.newPath || file.oldPath,
    oldPath: file.oldPath,
    newPath: file.newPath,
    renamed: file.renamed,
    ranges: file.ranges,
  }));
}

function gitText(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function readUnifiedDiff(base, head, cwd) {
  return gitText(
    ["diff", "-U0", "-M", "--end-of-options", base, head],
    cwd
  );
}

export function gitShow(revision, path, cwd) {
  return gitText(["show", `${revision}:${path}`], cwd);
}

/**
 * Same `git diff --name-status -M -z` enumeration loadComparison uses,
 * with an explicit cwd so trusted verify can reuse it against fetched
 * objects without depending on process.cwd().
 */
export function listChangedFiles(base, head, cwd) {
  const output = gitText(
    ["diff", "--name-status", "-M", "-z", "--end-of-options", base, head],
    cwd
  );
  return pathsFromDiffNameStatus(output);
}

function porcelainPath(line) {
  const rest = line.length >= 3 ? line.slice(3) : line;
  const separator = " -> ";
  const renamed = rest.indexOf(separator);
  const spec = renamed === -1 ? rest : rest.slice(renamed + separator.length);
  if (spec.startsWith('"') && spec.endsWith('"') && spec.length >= 2) {
    return spec.slice(1, -1).replace(/\\"/g, '"');
  }
  return spec;
}

/**
 * Fail closed: a dirty subject path would be silently overwritten with
 * HEAD bytes by restoreOriginals(). Restricted to `subjectPaths` so a
 * fixture's untracked non-subjects (package.json, event payload) do not
 * refuse the run. If git status itself cannot run, treat as unsafe.
 */
function inspectSubjectWorkingTree(cwd, subjectPaths) {
  if (subjectPaths.length === 0) {
    return { paths: [], error: null };
  }
  try {
    const porcelain = gitText(
      ["status", "--porcelain", "--end-of-options", "--", ...subjectPaths],
      cwd
    );
    const paths = [];
    for (const line of String(porcelain).split(/\r?\n/)) {
      if (!line) continue;
      paths.push(porcelainPath(line));
    }
    return { paths, error: null };
  } catch (error) {
    return {
      paths: [],
      error: String(error.message ?? error),
    };
  }
}

function mutantTimeoutMs(env) {
  const raw = env.MUTATION_PROOF_MUTANT_TIMEOUT_MS;
  const parsed = raw ? Number(raw) : DEFAULT_MUTANT_TIMEOUT_MS;
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MUTANT_TIMEOUT_MS;
}

function mutantCap(env) {
  const raw = env?.MUTATION_PROOF_MUTANT_CAP;
  const parsed =
    raw === undefined || raw === "" ? DEFAULT_MUTANT_CAP : Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_MUTANT_CAP;
}

/**
 * Truncate the generated mutant list *before* the execution loop.
 * `truncated` is the count of generated mutants that will not run.
 */
export function capRunnableMutants(runnable, cap) {
  const bound =
    Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : DEFAULT_MUTANT_CAP;
  if (runnable.length <= bound) {
    return { runnable, truncated: 0 };
  }
  return {
    runnable: runnable.slice(0, bound),
    truncated: runnable.length - bound,
  };
}

/**
 * Pure mutant-plan derivation shared by the untrusted executor and the
 * trusted verifier. `runnable` is the post-parse-filter, post-cap set
 * that execute would actually run — never the raw generateMutants()
 * candidate list.
 *
 * `readSource(path)` returns HEAD-side text for that repo-relative path.
 * Execute and verify pass the same `gitShow` against different repo
 * state so the plan cannot drift.
 *
 * @param {{
 *   changedFiles: string[],
 *   diffText: string,
 *   cap?: number,
 * }} input
 * @param {(path: string) => string} readSource
 */
export function deriveMutantPlan(
  { changedFiles, diffText, cap = DEFAULT_MUTANT_CAP },
  readSource
) {
  const subjectPaths = [
    ...new Set(
      changedFiles
        .map((path) => normalizeRepoPath(path))
        .filter((path) => isMutationSubjectFile(path))
    ),
  ];

  if (subjectPaths.length === 0) {
    return { kind: "skip", reason: "no-subject" };
  }

  const diffFiles = changedLineRangesFromUnifiedDiff(diffText);
  const diffByPath = new Map();
  for (const file of diffFiles) {
    if (file.newPath) diffByPath.set(normalizeRepoPath(file.newPath), file);
    if (file.path) diffByPath.set(normalizeRepoPath(file.path), file);
  }

  const subjects = [];
  let sawPureRenameOnly = true;
  for (const path of subjectPaths) {
    const fileDiff = diffByPath.get(path);
    if (!fileDiff) {
      sawPureRenameOnly = false;
      continue;
    }
    const destination = fileDiff.newPath
      ? normalizeRepoPath(fileDiff.newPath)
      : path;
    if (fileDiff.renamed && fileDiff.ranges.length === 0) {
      continue;
    }
    sawPureRenameOnly = false;
    if (fileDiff.ranges.length === 0) {
      continue;
    }
    subjects.push({
      path: destination,
      ranges: fileDiff.ranges,
    });
  }

  if (subjects.length === 0) {
    return {
      kind: "skip",
      reason: sawPureRenameOnly ? "pure-rename" : "no-subject",
    };
  }

  const generatedMutants = [];
  for (const subject of subjects) {
    let source;
    try {
      source = readSource(subject.path);
    } catch (error) {
      return {
        kind: "error",
        reason: "parse-failed",
        message: `Could not read head bytes for ${subject.path}: ${error.message}`,
      };
    }
    if (sourceHasParseErrors(source, subject.path)) {
      return {
        kind: "error",
        reason: "parse-failed",
        message: `Unparseable guard: ${subject.path}`,
      };
    }
    generatedMutants.push(
      ...generateMutants(source, subject.path, subject.ranges)
    );
  }

  let runnable = [];
  for (const mutant of generatedMutants) {
    if (sourceHasParseErrors(mutant.source, mutant.path)) continue;
    runnable.push(mutant);
  }

  if (runnable.length === 0) {
    return { kind: "error", reason: "no-mutants", message: "" };
  }

  const capped = capRunnableMutants(runnable, cap);
  return {
    kind: "ok",
    subjects,
    runnable: capped.runnable,
    truncated: capped.truncated,
  };
}

/**
 * JSON-only artifact schema for the trusted verifier. Additive — does
 * not change formatExecuteResult's stdout text format. `start` is
 * included so two same-operator mutants on one line stay distinct.
 */
export function toVerifiableResult(result, { baseSha, headSha, prNumber }) {
  return {
    verdict: result.verdict,
    reason: result.reason ?? null,
    baseSha,
    headSha,
    prNumber,
    mutants: (result.mutants ?? []).map((m) => ({
      operator: m.operator,
      path: m.path,
      line: m.line,
      start: m.start,
      status: m.status,
    })),
    truncated: result.truncated ?? 0,
  };
}

function truncationNote(truncated, cap) {
  if (truncated <= 0) return "";
  return `Truncated: ${truncated} generated mutant(s) were not run (cap=${cap}).`;
}

function isolateChildEnv(env) {
  const next = { ...env };
  delete next.NODE_TEST_CONTEXT;
  delete next.NODE_TEST_PORT;
  delete next.VITEST;
  delete next.VITEST_MODE;
  delete next.VITEST_WORKER_ID;
  delete next.VITEST_POOL_ID;
  return next;
}

function isAssertionFailureMessage(message) {
  return ASSERTION_FAILURE.test(String(message));
}

function unquoteYamlScalar(value) {
  const trimmed = String(value).trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Top-level TAP YAML diagnostic fields only. Nested block content is not
 * scanned for assertion identity — a stack or location that happens to
 * mention AssertionError is not a kill.
 */
function tapYamlTopFields(yaml) {
  const lines = String(yaml).split(/\n/);
  let minIndent = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.match(/^(\s*)/)[1].length;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent)) minIndent = 0;

  const fields = {};
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\s*)([A-Za-z_]+):\s*(.*)$/);
    if (!match || match[1].length !== minIndent) continue;
    const key = match[2];
    const rest = match[3];
    if (/^[|>][+-]?$/.test(rest.trim())) {
      const content = [];
      const childIndent = minIndent + 2;
      i += 1;
      while (i < lines.length) {
        const child = lines[i];
        if (child.trim() === "") {
          content.push("");
          i += 1;
          continue;
        }
        const indent = child.match(/^(\s*)/)[1].length;
        if (indent < childIndent) {
          i -= 1;
          break;
        }
        content.push(child.slice(childIndent));
        i += 1;
      }
      fields[key] = content.join("\n");
    } else {
      fields[key] = unquoteYamlScalar(rest);
    }
  }
  return fields;
}

/**
 * Assertion identity is taken from the structured TAP YAML `code` field only.
 * This executor always spawns `node --test`, and the repo's `scripts/*.test.mjs`
 * use `node:assert`, which always sets `code: 'ERR_ASSERTION'` on a genuine
 * assertion failure (verified in real TAP, including for an indented subtest).
 * Match `code` exactly after scalar unquoting — not by substring or regex —
 * so a message that merely contains the token cannot qualify. `name` is
 * deliberately not trusted: it is `error.name`, a mutable public property any
 * non-assertion error can set (e.g. `e.name = "AssertionError"`). `error`
 * stays excluded: it is free-text from the thrown value.
 */
function yamlHasAssertionIdentity(yaml) {
  const fields = tapYamlTopFields(yaml);
  return fields.code === "ERR_ASSERTION";
}

/**
 * TAP test points at any indentation. Node's TAP reporter indents subtests,
 * and assertion identity lives on the indented child, not the column-zero
 * parent (`failureType: 'subtestsFailed'`). Comment lines (`#`, including
 * indented `# Subtest:`) are skipped and never contribute assertion identity.
 * YAML diagnostics belong to the preceding `ok` / `not ok` point; the
 * `---` / `...` fence is indented relative to that point. Nested YAML
 * (`stack:`) is not scanned for identity — only top-level fields later.
 */
function parseTapPoints(output) {
  const lines = String(output).split(/\r?\n/);
  const points = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*#/.test(line)) continue;
    const indent = line.match(/^(\s*)/)[1].length;
    const point = /^(not )?ok\s+\d+\b/.exec(line.slice(indent));
    if (!point) continue;
    const failed = Boolean(point[1]);
    let yaml = "";
    let j = i + 1;
    while (j < lines.length && lines[j] === "") j += 1;
    const open = j < lines.length ? lines[j].match(/^(\s+)---\s*$/) : null;
    if (open && open[1].length > indent) {
      const fenceIndent = open[1].length;
      j += 1;
      const yamlLines = [];
      while (j < lines.length) {
        const close = lines[j].match(/^(\s+)\.\.\.\s*$/);
        if (close && close[1].length === fenceIndent) break;
        yamlLines.push(lines[j]);
        j += 1;
      }
      yaml = yamlLines.join("\n");
      i = j;
    }
    points.push({ failed, yaml });
  }
  return points;
}

function parseVitestJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function classifyVitestJson(json) {
  if (!json || typeof json !== "object") return null;
  const testsExecuted = Number(json.numTotalTests ?? 0);
  const failed = Number(json.numFailedTests ?? 0);
  let assertionFailures = 0;
  for (const suite of json.testResults ?? []) {
    for (const assertion of suite.assertionResults ?? []) {
      if (assertion.status !== "failed") continue;
      const messages = assertion.failureMessages ?? [];
      if (messages.some(isAssertionFailureMessage)) assertionFailures += 1;
    }
  }
  return { testsExecuted, failed, assertionFailures };
}

export function parseNodeTestTap(output) {
  const testsMatch = output.match(/^# tests (\d+)\s*$/m);
  const failMatch = output.match(/^# fail (\d+)\s*$/m);
  if (!testsMatch) return null;
  const testsExecuted = Number(testsMatch[1]);
  const failed = failMatch ? Number(failMatch[1]) : 0;
  let assertionFailures = 0;
  for (const point of parseTapPoints(output)) {
    if (!point.failed) continue;
    if (yamlHasAssertionIdentity(point.yaml)) assertionFailures += 1;
  }
  return { testsExecuted, failed, assertionFailures };
}

function parseNodeTestJson(output) {
  const events = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // mixed stdout
    }
  }
  if (events.length === 0) return null;
  let testsExecuted = 0;
  let failed = 0;
  let assertionFailures = 0;
  for (const event of events) {
    if (event.type === "test:pass") {
      if (event.data?.details && event.data.nesting !== undefined) {
        testsExecuted += 1;
      } else {
        testsExecuted += 1;
      }
    } else if (event.type === "test:fail") {
      testsExecuted += 1;
      failed += 1;
      const error = event.data?.details?.error;
      const code = error?.code ?? error?.cause?.code ?? "";
      const name = error?.failureType ?? error?.name ?? "";
      const message = `${code} ${name} ${error?.message ?? ""}`;
      if (isAssertionFailureMessage(message)) assertionFailures += 1;
    }
  }
  return { testsExecuted, failed, assertionFailures };
}

export function classifySpawnedTestRun(spawnResult, reporterKind) {
  if (
    spawnResult.error?.code === "ETIMEDOUT" ||
    spawnResult.signal === "SIGTERM" ||
    spawnResult.signal === "SIGKILL"
  ) {
    return { kind: "timeout" };
  }
  const stdout = `${spawnResult.stdout ?? ""}${spawnResult.stderr ?? ""}`;
  let parsed = null;
  if (reporterKind === "vitest") {
    parsed = classifyVitestJson(spawnResult.json ?? parseVitestJson(stdout));
  } else {
    parsed = parseNodeTestTap(stdout) ?? parseNodeTestJson(stdout);
  }
  if (!parsed) {
    return spawnResult.status === 0
      ? { kind: "crash" }
      : { kind: "crash" };
  }
  if (parsed.testsExecuted === 0) return { kind: "zero-tests" };
  if (parsed.failed === 0 && spawnResult.status === 0) {
    return { kind: "passed" };
  }
  if (parsed.assertionFailures > 0) return { kind: "assertion-failure" };
  if (parsed.failed > 0) return { kind: "non-assertion-failure" };
  if (spawnResult.status === 0) return { kind: "passed" };
  return { kind: "crash" };
}

/**
 * Keep each spawn tree in one process group and let that group's owner reap
 * it (#2332). `spawnSync`'s timeout kills only the direct child, so a
 * `node --test` grandchild is re-parented to PID 1 and keeps looping, but
 * group membership survives re-parenting. The outermost caller detaches the
 * child into its own group and SIGKILLs that group after the spawn returns. When
 * `MUTATION_PROOF_PROCESS_GROUP` is already set, an ancestor owns the group:
 * stay in it and do not signal it, or this process would kill itself. The
 * owner reaps the whole tree when it finishes.
 */
export function spawnSyncProcessGroup(command, args, options = {}) {
  if (process.platform === "win32") {
    return spawnSync(command, args, options);
  }
  if (process.env.MUTATION_PROOF_PROCESS_GROUP) {
    return spawnSync(command, args, options);
  }
  const baseEnv = options.env === undefined ? process.env : options.env;
  const result = spawnSync(command, args, {
    ...options,
    detached: true,
    env: {
      ...baseEnv,
      MUTATION_PROOF_PROCESS_GROUP: "1",
    },
  });
  if (result?.pid) {
    try {
      process.kill(-result.pid, "SIGKILL");
    } catch (error) {
      if (error?.code !== "ESRCH" && error?.code !== "EPERM") throw error;
    }
  }
  return result;
}

function tryImportMutant(absPath, timeoutMs, cwd) {
  const url = pathToFileURL(absPath).href;
  const result = spawnSyncProcessGroup(
    process.execPath,
    ["--input-type=module", "-e", `import(${JSON.stringify(url)})`],
    {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (result.error?.code === "ETIMEDOUT" || result.signal) {
    return { kind: "timeout" };
  }
  if (result.status !== 0) return { kind: "import-failed" };
  return { kind: "ok" };
}

function runVitest(testPath, cwd, timeoutMs, env) {
  const jsonDir = mkdtempSync(join(tmpdir(), "mutation-proof-vitest-"));
  const jsonPath = join(jsonDir, "result.json");
  try {
    const result = spawnSyncProcessGroup(
      "npx",
      [
        "vitest",
        "run",
        testPath,
        "--reporter=json",
        `--outputFile=${jsonPath}`,
      ],
      {
        cwd,
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        env: isolateChildEnv({
          ...env,
          NODE_ENV: env.NODE_ENV === "production" ? "test" : env.NODE_ENV,
        }),
      }
    );
    let json = null;
    if (existsSync(jsonPath)) {
      try {
        json = JSON.parse(readFileSync(jsonPath, "utf8"));
      } catch {
        json = null;
      }
    }
    return { ...result, json };
  } finally {
    rmSync(jsonDir, { recursive: true, force: true });
  }
}

function runNodeTest(testPath, cwd, timeoutMs, env) {
  return spawnSyncProcessGroup(
    process.execPath,
    ["--test", "--test-reporter=tap", testPath],
    {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      env: isolateChildEnv(env),
    }
  );
}

export function runNamedTestFile(testPath, cwd, env) {
  const dispatcher = testDispatcher(testPath);
  if (!dispatcher) {
    return { kind: "uncollected" };
  }
  const timeoutMs = mutantTimeoutMs(env);
  if (dispatcher === "vitest") {
    const spawned = runVitest(testPath, cwd, timeoutMs, env);
    return classifySpawnedTestRun(spawned, "vitest");
  }
  const spawned = runNodeTest(testPath, cwd, timeoutMs, env);
  return classifySpawnedTestRun(spawned, "node-test");
}

function makeError(reason, extras = {}) {
  return {
    verdict: "ERROR",
    reason,
    exitCode: 1,
    mutants: extras.mutants ?? [],
    message: extras.message ?? "",
    truncated: extras.truncated ?? 0,
  };
}

function makeSkip(message = "") {
  return {
    verdict: "SKIP",
    reason: null,
    exitCode: 0,
    mutants: [],
    message,
    truncated: 0,
  };
}

function makeKilled(mutants, extras = {}) {
  return {
    verdict: "KILLED",
    reason: null,
    exitCode: 0,
    mutants,
    message: extras.message ?? "",
    truncated: extras.truncated ?? 0,
  };
}

function makeSurvived(mutants, extras = {}) {
  return {
    verdict: "SURVIVED",
    reason: null,
    exitCode: 0,
    mutants,
    message: extras.message ?? "",
    truncated: extras.truncated ?? 0,
  };
}

function stillbornReason(kind) {
  if (kind === "import-failed" || kind === "parse-failed") return "parse-failed";
  return "uncollected-test";
}

function restoreOriginals(originals) {
  for (const [absPath, bytes] of originals) {
    writeFileSync(absPath, bytes);
  }
}

function originalsMatch(originals) {
  for (const [absPath, bytes] of originals) {
    if (readFileSync(absPath, "utf8") !== bytes) return false;
  }
  return true;
}

function applyMutantAndRun({
  mutant,
  originalBytes,
  absPath,
  namedTestPath,
  cwd,
  env,
  timeoutMs,
}) {
  if (sourceHasParseErrors(mutant.source, mutant.path)) {
    return { kind: "discard-unparseable", mutant };
  }
  writeFileSync(absPath, mutant.source);
  try {
    if (isJsSource(mutant.path)) {
      const loaded = tryImportMutant(absPath, timeoutMs, cwd);
      if (loaded.kind !== "ok") {
        return { kind: loaded.kind === "timeout" ? "timeout" : "import-failed", mutant };
      }
    }
    const run = runNamedTestFile(namedTestPath, cwd, env);
    return { kind: run.kind, mutant };
  } finally {
    writeFileSync(absPath, originalBytes);
  }
}

export function parseVerdictOutput(text) {
  let verdict = null;
  let reason = null;
  let truncated = 0;
  const mutants = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith("MUTATION_PROOF_VERDICT=")) {
      verdict = line.slice("MUTATION_PROOF_VERDICT=".length);
    } else if (line.startsWith("reason=")) {
      reason = line.slice("reason=".length);
    } else if (line.startsWith("MUTATION_PROOF_TRUNCATED=")) {
      const parsed = Number(line.slice("MUTATION_PROOF_TRUNCATED=".length));
      truncated = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } else if (line.startsWith("MUTATION_PROOF_MUTANT=")) {
      const [operator, path, lineNumber, status] = line
        .slice("MUTATION_PROOF_MUTANT=".length)
        .split("|");
      mutants.push({
        operator,
        path,
        line: Number(lineNumber),
        status,
      });
    }
  }
  return { verdict, reason, mutants, truncated };
}

export function formatExecuteResult(result) {
  const lines = [`MUTATION_PROOF_VERDICT=${result.verdict}`];
  if (result.verdict === "ERROR" && result.reason) {
    lines.push(`reason=${result.reason}`);
  }
  if ((result.truncated ?? 0) > 0) {
    lines.push(`MUTATION_PROOF_TRUNCATED=${result.truncated}`);
  }
  for (const mutant of result.mutants ?? []) {
    lines.push(
      `MUTATION_PROOF_MUTANT=${mutant.operator}|${mutant.path}|${mutant.line}|${mutant.status}`
    );
  }
  if (result.message) lines.push(result.message);
  return `${lines.join("\n")}\n`;
}

export function executeMutationProof({
  argv = process.argv.slice(2),
  env = process.env,
  cwd = process.cwd(),
} = {}) {
  let comparison;
  try {
    comparison = loadComparison(argv, env);
  } catch (error) {
    return makeError("parse-failed", { message: String(error.message ?? error) });
  }

  const changedFiles = comparison.changedFiles.map(normalizeRepoPath);
  const guardFiles = changedFiles.filter((path) => isGuardSensorFile(path));
  const subjectPaths = [
    ...new Set(changedFiles.filter((path) => isMutationSubjectFile(path))),
  ];

  if (guardFiles.length === 0) {
    return makeSkip("No guard/sensor file changed.");
  }

  if (subjectPaths.length === 0) {
    return makeSkip("No JS/TS non-test mutation-subject source changed.");
  }

  const metadata = parseQualityMetadata(comparison.body, comparison.repository);
  const marker = metadata.mutationProof;
  if (!marker?.present) {
    return makeSkip("No Mutation-proof marker present.");
  }
  const namedTestPath = marker.testPath
    ? normalizeRepoPath(marker.testPath)
    : null;
  if (!namedTestPath) {
    return makeError("missing-test");
  }

  const namedAbs = join(cwd, namedTestPath);
  if (!existsSync(namedAbs)) {
    return makeError("missing-test");
  }
  if (!testDispatcher(namedTestPath)) {
    return makeError("uncollected-test");
  }

  let diffText;
  try {
    diffText = readUnifiedDiff(comparison.base, comparison.head, cwd);
  } catch (error) {
    return makeError("parse-failed", {
      message: `Could not compute merge-base hunks: ${error.message}`,
    });
  }

  const cap = mutantCap(env);
  const plan = deriveMutantPlan(
    { changedFiles, diffText, cap },
    (path) => gitShow(comparison.head, path, cwd)
  );

  if (plan.kind === "skip") {
    return plan.reason === "pure-rename"
      ? makeSkip("Pure rename with no hunks.")
      : makeSkip("No parseable subject source changed.");
  }
  if (plan.kind === "error") {
    return makeError(plan.reason, { message: plan.message ?? "" });
  }

  const dirty = inspectSubjectWorkingTree(
    cwd,
    plan.subjects.map((subject) => subject.path)
  );
  if (dirty.error) {
    return makeError("dirty-working-tree", {
      message: `Could not read git status for mutation subjects; refuse to run: ${dirty.error}`,
    });
  }
  if (dirty.paths.length > 0) {
    return makeError("dirty-working-tree", {
      message:
        "Refusing to run: uncommitted changes on mutation subject path(s) would be overwritten:\n" +
        dirty.paths.map((path) => `  ${path}`).join("\n"),
    });
  }

  const originals = new Map();
  for (const subject of plan.subjects) {
    let source;
    try {
      source = gitShow(comparison.head, subject.path, cwd);
    } catch (error) {
      return makeError("parse-failed", {
        message: `Could not read head bytes for ${subject.path}: ${error.message}`,
      });
    }
    originals.set(join(cwd, subject.path), source);
  }

  let runnable = plan.runnable.map((mutant) => ({
    ...mutant,
    absPath: join(cwd, mutant.path),
    originalBytes: originals.get(join(cwd, mutant.path)),
  }));
  const truncated = plan.truncated;
  const truncationExtras = {
    truncated,
    message: truncationNote(truncated, cap),
  };

  const timeoutMs = mutantTimeoutMs(env);
  const baseline = runNamedTestFile(namedTestPath, cwd, env);
  if (baseline.kind === "uncollected" || baseline.kind === "zero-tests") {
    return makeError("uncollected-test");
  }
  if (baseline.kind !== "passed") {
    return makeError("red-baseline");
  }

  const results = [];
  try {
    for (const mutant of runnable) {
      const first = applyMutantAndRun({
        mutant,
        originalBytes: mutant.originalBytes,
        absPath: mutant.absPath,
        namedTestPath,
        cwd,
        env,
        timeoutMs,
      });
      if (first.kind === "discard-unparseable") {
        first.status = "discarded";
        results.push(first);
        continue;
      }
      if (first.kind === "assertion-failure") {
        const second = applyMutantAndRun({
          mutant,
          originalBytes: mutant.originalBytes,
          absPath: mutant.absPath,
          namedTestPath,
          cwd,
          env,
          timeoutMs,
        });
        if (second.kind !== "assertion-failure") {
          restoreOriginals(originals);
          return makeError("flake-disagreement", {
            mutants: [
              {
                operator: mutant.operator,
                path: mutant.path,
                line: mutant.line,
                start: mutant.start,
                status: "flake-disagreement",
              },
            ],
            ...truncationExtras,
          });
        }
        results.push({ ...first, status: "killed" });
        continue;
      }
      if (first.kind === "passed") {
        results.push({ ...first, status: "survived" });
        continue;
      }
      results.push({
        ...first,
        status: "stillborn",
      });
    }
  } finally {
    restoreOriginals(originals);
  }

  if (!originalsMatch(originals)) {
    restoreOriginals(originals);
    return makeError("restore-failed", truncationExtras);
  }

  const post = runNamedTestFile(namedTestPath, cwd, env);
  if (post.kind !== "passed") {
    return makeError("restore-failed", truncationExtras);
  }

  const reported = results
    .filter((result) => result.status !== "discarded")
    .map((result) => ({
      operator: result.mutant.operator,
      path: result.mutant.path,
      line: result.mutant.line,
      start: result.mutant.start,
      status: result.status,
    }));

  const credited = results.filter((result) => result.status === "killed");
  const stillborn = results.filter((result) => result.status === "stillborn");
  const discarded = results.filter((result) => result.status === "discarded");

  if (credited.length > 0) {
    return makeKilled(reported, truncationExtras);
  }
  if (runnable.length > 0 && discarded.length === runnable.length) {
    return makeError("no-mutants", { mutants: reported, ...truncationExtras });
  }
  if (stillborn.length > 0) {
    return makeError(stillbornReason(stillborn[0].kind), {
      mutants: reported,
      ...truncationExtras,
    });
  }
  return makeSurvived(reported, truncationExtras);
}

function comparisonMetaFromArgv(argv, env) {
  try {
    const comparison = loadComparison(argv, env);
    return {
      baseSha: comparison.eventBase ?? null,
      headSha: comparison.head ?? null,
      prNumber:
        comparison.prNumber === undefined || comparison.prNumber === null
          ? null
          : Number(comparison.prNumber),
    };
  } catch {
    return { baseSha: null, headSha: null, prNumber: null };
  }
}

export function executeMutationProofMain(
  argv = process.argv.slice(2),
  { env = process.env, cwd = process.cwd() } = {}
) {
  const result = executeMutationProof({
    argv,
    env,
    cwd,
  });
  process.stdout.write(formatExecuteResult(result));
  const meta = comparisonMetaFromArgv(argv, env);
  const payload = toVerifiableResult(result, meta);
  writeFileSync(
    join(cwd, RESULT_JSON_NAME),
    `${JSON.stringify(payload, null, 2)}\n`
  );
  return {
    result,
    baseSha: payload.baseSha,
    headSha: payload.headSha,
    prNumber: payload.prNumber,
    exitCode: result.exitCode,
  };
}
