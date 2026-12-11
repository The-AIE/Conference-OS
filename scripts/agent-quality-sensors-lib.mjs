/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix as posixPath } from "node:path";
import ts from "typescript";

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/i;
const ISSUE_SHORTHAND = /(?:^|[\s(])#([1-9]\d*)\b/;
const MARKER_LABELS = {
  newSpec: "New-spec",
  testIntegrity: "Test-integrity",
  // Label is "Mutation-proof" (used in PR bodies and #1485). The marker is a
  // stated, reviewable claim that a mutation proof exists; it is not itself a
  // mutation proof. Issue #1487 tracks making the claim enforceable.
  mutationProof: "Mutation-proof",
  // Label is "Archive-data" (used in PR bodies and #1576). The marker is a
  // stated, reviewable claim that the archive-data change is intentional; it
  // is not itself proof the content is real.
  archiveData: "Archive-data",
};
export const ARCHIVE_DATA_MANIFEST_PATH =
  "src/lib/seed-real-content-manifest.json";
const GUARD_SENSOR_BASENAME = /(guard|guards|sensor|sensors)/i;
// Changing a path in this set fires the mutation-proof gate: the gate
// requires a reviewable mutation-proof claim. That is not the same as
// being a valid named proof: isTestFile() still excludes ordinary tests
// from the guard scan, and isMutationProofTestFile() still accepts a
// listed test file as the named proof. Head-side tampering of these
// files is not the threat model — the workflow executes the analyzer
// from TRUSTED BASE (pull_request_target + base.sha), so a PR cannot
// run its own copy of the sensor. Listing the tests that police the
// gate here means a change to those tests — including incidental or
// formatting-only edits — still requires a reviewable mutation-proof
// claim. That conservative fire is intentional; the no-false-positive
// claim is only for unrelated paths. Independent review, and the
// enforcement tracked in issue #1487, are external dependencies; this
// code does not cause them.
// Not a transitive closure: an unlisted local helper already imported
// by a listed file, or a mutable external `uses:` pin, can change
// without firing. That limitation is not addressed here.
export const MUTATION_PROOF_ENFORCEMENT_PATHS = new Set([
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
const TEST_FILENAME = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/i;
const MUTATION_PROOF_VALUE = /^(.+?)\s*->\s+(\S+)(?:\s+(.+))?$/;
const WEAKENING_DIRECTIVES = [
  { label: "eslint-disable", pattern: /\beslint-disable\b/g },
  { label: "@ts-ignore", pattern: /@ts-ignore\b/g },
  { label: "@ts-expect-error", pattern: /@ts-expect-error\b/g },
  { label: "coverage-ignore", pattern: /\b(?:istanbul|c8)\s+ignore\b/g },
];

function normalizeTitle(value) {
  return value
    .replace(/\\(["'`\\])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function scriptKindForPath(path) {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function propertyChain(expression) {
  if (ts.isIdentifier(expression)) return [expression.text];
  if (ts.isPropertyAccessExpression(expression)) {
    const prefix = propertyChain(expression.expression);
    return prefix ? [...prefix, expression.name.text] : null;
  }
  return null;
}

function rootIdentifier(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (
    ts.isPropertyAccessExpression(expression) ||
    ts.isElementAccessExpression(expression)
  ) {
    return rootIdentifier(expression.expression);
  }
  if (ts.isCallExpression(expression)) {
    return rootIdentifier(expression.expression);
  }
  return null;
}

function unwrapRegistrationExpression(expression) {
  const trailing = [];
  let current = expression;
  while (ts.isPropertyAccessExpression(current)) {
    trailing.unshift(current.name.text);
    current = current.expression;
  }

  if (ts.isCallExpression(current)) {
    const innerChain = propertyChain(current.expression);
    if (!innerChain?.includes("each")) return null;
    return { chain: [...innerChain, ...trailing], curried: true };
  }

  const chain = propertyChain(expression);
  return chain ? { chain, curried: false } : null;
}

function isNestedEachBuilder(call) {
  if (!propertyChain(call.expression)?.includes("each")) return false;
  let current = call;
  let parent = current.parent;
  while (
    parent &&
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === current
  ) {
    current = parent;
    parent = current.parent;
  }
  return Boolean(
    parent && ts.isCallExpression(parent) && parent.expression === current
  );
}

function classifyRegistrationChain(chain, curried) {
  const [root, ...members] = chain;
  if (!["test", "it", "describe"].includes(root)) return null;
  if (members.includes("each") !== curried) return null;

  const playwrightDescribe = root === "test" && members[0] === "describe";
  const kind = root === "describe" || playwrightDescribe ? "describe" : "test";
  const modifiers = new Set(["skip", "todo", "only"]);
  const allowed = playwrightDescribe
    ? new Set(["describe", "skip", "todo", "only", "each", "parallel", "serial"])
    : kind === "describe"
      ? new Set([
          "skip",
          "todo",
          "only",
          "each",
          "concurrent",
          "sequential",
          "shuffle",
        ])
      : new Set([
          "skip",
          "todo",
          "only",
          "each",
          "concurrent",
          "sequential",
          "fails",
        ]);
  if (members.some((member) => !allowed.has(member))) return null;
  if (members.filter((member) => member === "each").length > 1) return null;
  if (members.filter((member) => member === "describe").length > 1) return null;

  return {
    root,
    kind,
    modifier: members.find((member) => modifiers.has(member)) ?? "active",
  };
}

function staticTitle(argument) {
  if (
    argument &&
    (ts.isStringLiteral(argument) ||
      ts.isNoSubstitutionTemplateLiteral(argument))
  ) {
    return normalizeTitle(argument.text);
  }
  return null;
}

function isAssertionCall(call) {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) {
    return expression.text === "expect" || expression.text === "assert";
  }
  const chain = propertyChain(expression);
  return chain?.[0] === "assert";
}

export function parseTestSource(source, path = "<fixture>") {
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(path)
  );
  const definitions = [];
  const unsupportedDefinitions = [];
  let assertionCount = 0;

  function visit(node) {
    if (ts.isCallExpression(node)) {
      if (isAssertionCall(node)) assertionCount += 1;
      if (!isNestedEachBuilder(node)) {
        const registration = unwrapRegistrationExpression(node.expression);
        const classification = registration
          ? classifyRegistrationChain(
              registration.chain,
              registration.curried
            )
          : null;
        const root = rootIdentifier(node.expression);
        const ignoredUtility =
          registration &&
          [
            "afterAll",
            "afterEach",
            "beforeAll",
            "beforeEach",
            "configure",
            "extend",
            "info",
            "setTimeout",
            "step",
            "use",
          ].includes(registration.chain.at(-1));
        if (classification) {
          const line =
            sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              .line + 1;
          const callee = registration.chain.join(".");
          const title = staticTitle(node.arguments[0]);
          if (title) {
            definitions.push({
              path,
              line,
              callee,
              kind: classification.kind,
              modifier: classification.modifier,
              title,
              signature: `${classification.kind}:${title}`,
            });
          } else {
            const titleExpression =
              node.arguments[0]?.getText(sourceFile).replace(/\s+/g, " ") ??
              "<missing>";
            unsupportedDefinitions.push({
              path,
              line,
              callee,
              kind: classification.kind,
              modifier: classification.modifier,
              title: titleExpression,
              signature: `${classification.kind}:${callee}:${titleExpression}`,
            });
          }
        } else if (
          ["test", "it", "describe"].includes(root) &&
          !ignoredUtility
        ) {
          const line =
            sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              .line + 1;
          const callee = node.expression
            .getText(sourceFile)
            .replace(/\s+/g, " ");
          const titleExpression =
            node.arguments[0]?.getText(sourceFile).replace(/\s+/g, " ") ??
            "<missing>";
          unsupportedDefinitions.push({
            path,
            line,
            callee,
            kind: root === "describe" ? "describe" : "test",
            modifier: "unsupported",
            title: titleExpression,
            signature: `unsupported:${root}:${callee}:${titleExpression}`,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  const weakeningDirectives = Object.fromEntries(
    WEAKENING_DIRECTIVES.map(({ label, pattern }) => [
      label,
      [...source.matchAll(pattern)].length,
    ])
  );

  return {
    definitions,
    unsupportedDefinitions,
    assertionCount,
    weakeningDirectives,
  };
}

export function collectTestInventory(files) {
  const definitions = [];
  const unsupportedDefinitions = [];
  let assertionCount = 0;
  const fileInventory = {};
  const weakeningDirectives = Object.fromEntries(
    WEAKENING_DIRECTIVES.map(({ label }) => [label, 0])
  );

  for (const [path, source] of Object.entries(files).sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const parsed = parseTestSource(source, path);
    definitions.push(...parsed.definitions);
    unsupportedDefinitions.push(...parsed.unsupportedDefinitions);
    assertionCount += parsed.assertionCount;
    fileInventory[path] = parsed;
    for (const [label, count] of Object.entries(parsed.weakeningDirectives)) {
      weakeningDirectives[label] += count;
    }
  }

  return {
    definitions,
    unsupportedDefinitions,
    assertionCount,
    weakeningDirectives,
    files: fileInventory,
  };
}

function multisetDifference(left, right, key) {
  const rightCounts = new Map();
  for (const value of right) {
    const identity = key(value);
    rightCounts.set(identity, (rightCounts.get(identity) ?? 0) + 1);
  }

  const difference = [];
  for (const value of left) {
    const identity = key(value);
    const available = rightCounts.get(identity) ?? 0;
    if (available > 0) {
      rightCounts.set(identity, available - 1);
    } else {
      difference.push(value);
    }
  }
  return difference;
}

function markerLines(body, label) {
  const visibleBody = body.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\s*-\\s+${escaped}:\\s*(.*?)\\s*$`, "gim");
  return [...visibleBody.matchAll(pattern)].map((match) => match[1].trim());
}

function issueReference(value, repository) {
  const shorthand = value.match(ISSUE_SHORTHAND);
  if (shorthand) return `#${shorthand[1]}`;

  if (repository) {
    const escapedRepository = repository.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const repositoryIssue = value.match(
      new RegExp(
        `https://github\\.com/${escapedRepository}/issues/([1-9]\\d*)\\b`,
        "i"
      )
    );
    if (repositoryIssue) return `#${repositoryIssue[1]}`;
  }

  return null;
}

function exactIssueReference(value, repository) {
  const shorthand = value.match(/^#([1-9]\d*)$/);
  if (shorthand) return `#${shorthand[1]}`;

  if (repository) {
    const escapedRepository = repository.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const repositoryIssue = value.match(
      new RegExp(
        `^https://github\\.com/${escapedRepository}/issues/([1-9]\\d*)/?$`,
        "i"
      )
    );
    if (repositoryIssue) return `#${repositoryIssue[1]}`;
  }

  return null;
}

function emptyMarker() {
  return { present: false, valid: false, issue: null, testPath: null, value: "" };
}

function parseMarker(
  body,
  label,
  repository,
  { intentional = false, mutationProof = false } = {}
) {
  const values = markerLines(body, label);
  if (values.length === 0) {
    return emptyMarker();
  }
  if (values.length > 1) {
    return {
      present: true,
      valid: false,
      issue: null,
      testPath: null,
      value: values.join(" | "),
      error: `PR body must contain at most one "- ${label}:" marker.`,
    };
  }

  const [value] = values;

  if (mutationProof) {
    const mutationProofMatch = value.match(MUTATION_PROOF_VALUE);
    const testPath = mutationProofMatch?.[2] ?? null;
    const issue = exactIssueReference(
      mutationProofMatch?.[3]?.trim() ?? "",
      repository
    );
    if (!mutationProofMatch) {
      return {
        present: true,
        valid: false,
        issue: null,
        testPath: null,
        value,
        error: `"- ${label}:" must match "<what was broken> -> <test file path> #123" or "<what was broken> -> <test file path> <repository issue URL>".`,
      };
    }
    if (!issue) {
      return {
        present: true,
        valid: false,
        issue: null,
        testPath,
        value,
        error: `"- ${label}:" must link an issue as #123 or a repository issue URL.`,
      };
    }
    return { present: true, valid: true, issue, testPath, value };
  }

  const intentionalMatch = intentional
    ? value.match(/^intentional\s+(.+)$/i)
    : null;
  const issue = intentional
    ? exactIssueReference(intentionalMatch?.[1]?.trim() ?? "", repository)
    : issueReference(value, repository);
  if (!issue) {
    return {
      present: true,
      valid: false,
      issue: null,
      testPath: null,
      value,
      error: intentional
        ? `"- ${label}:" must exactly match "intentional #123" or "intentional <repository issue URL>".`
        : `"- ${label}:" must link an issue as #123 or a repository issue URL.`,
    };
  }

  return { present: true, valid: true, issue, testPath: null, value };
}

export function parseQualityMetadata(body = "", repository = "") {
  return {
    newSpec: parseMarker(body, MARKER_LABELS.newSpec, repository),
    testIntegrity: parseMarker(
      body,
      MARKER_LABELS.testIntegrity,
      repository,
      { intentional: true }
    ),
    mutationProof: parseMarker(
      body,
      MARKER_LABELS.mutationProof,
      repository,
      { mutationProof: true }
    ),
    archiveData: parseMarker(
      body,
      MARKER_LABELS.archiveData,
      repository,
      { intentional: true }
    ),
  };
}

function todoDefinitions(inventory) {
  return inventory.definitions.filter(
    ({ kind, modifier, path }) =>
      ["test", "describe"].includes(kind) &&
      modifier === "todo" &&
      path.replaceAll("\\", "/").startsWith("tests/spec/")
  );
}

export function analyzeSpecTodoDelta({
  baseFiles,
  headFiles,
  metadata = parseQualityMetadata(),
}) {
  const baseTodos = todoDefinitions(collectTestInventory(baseFiles));
  const headTodos = todoDefinitions(collectTestInventory(headFiles));
  const identity = ({ signature }) => signature;
  const added = multisetDifference(headTodos, baseTodos, identity);
  const removed = multisetDifference(baseTodos, headTodos, identity);
  const delta = headTodos.length - baseTodos.length;
  const blockers = [];
  const notices = [];

  if (added.length > 0 && !metadata.newSpec.valid) {
    blockers.push(
      `${added.length} executable spec todo identity/identities were added (${baseTodos.length} -> ${headTodos.length}, delta ${delta >= 0 ? "+" : ""}${delta}). Add "- New-spec: #<issue>" to the PR body.`
    );
    if (metadata.newSpec.error) blockers.push(metadata.newSpec.error);
  } else if (added.length > 0) {
    notices.push(
      `Accepted ${added.length} new executable spec todo identity/identities under issue ${metadata.newSpec.issue}.`
    );
  }

  return {
    passed: blockers.length === 0,
    blockers,
    advisories: [],
    notices,
    baseCount: baseTodos.length,
    headCount: headTodos.length,
    delta,
    added,
    removed,
  };
}

export function analyzeTestIntegrity({
  baseFiles,
  headFiles,
  metadata = parseQualityMetadata(),
}) {
  const base = collectTestInventory(baseFiles);
  const head = collectTestInventory(headFiles);
  const identity = ({ signature }) => signature;
  const removedDefinitions = multisetDifference(
    base.definitions,
    head.definitions,
    identity
  );
  const restrictedIdentity = ({ signature, modifier }) =>
    `${signature}:${modifier}`;
  const baseRestricted = base.definitions.filter(({ modifier }) =>
    ["skip", "todo", "only"].includes(modifier)
  );
  const headRestricted = head.definitions.filter(({ modifier }) =>
    ["skip", "todo", "only"].includes(modifier)
  );
  const newlyRestricted = multisetDifference(
    headRestricted,
    baseRestricted,
    restrictedIdentity
  );
  const unapprovedRestricted = newlyRestricted.filter((definition) => {
    const isSpecTodo =
      definition.modifier === "todo" &&
      definition.path.replaceAll("\\", "/").startsWith("tests/spec/");
    return !metadata.testIntegrity.valid && !(isSpecTodo && metadata.newSpec.valid);
  });
  const blockers = [];
  const advisories = [];
  const notices = [];
  const assertionDrops = [];
  const addedWeakeningDirectives = [];
  const unsupportedIdentity = ({ signature }) => signature;
  const removedUnsupportedDefinitions = multisetDifference(
    base.unsupportedDefinitions,
    head.unsupportedDefinitions,
    unsupportedIdentity
  );
  const addedUnsupportedDefinitions = multisetDifference(
    head.unsupportedDefinitions,
    base.unsupportedDefinitions,
    unsupportedIdentity
  );

  if (removedDefinitions.length > 0 && !metadata.testIntegrity.valid) {
    blockers.push(
      `${removedDefinitions.length} direct, statically named test definition(s) disappeared. Restore them or add "- Test-integrity: intentional #<issue>" to the PR body.`
    );
    if (metadata.testIntegrity.error) blockers.push(metadata.testIntegrity.error);
  } else if (removedDefinitions.length > 0) {
    notices.push(
      `Accepted ${removedDefinitions.length} intentional test definition change(s) under issue ${metadata.testIntegrity.issue}.`
    );
  }

  if (unapprovedRestricted.length > 0) {
    blockers.push(
      `${unapprovedRestricted.length} statically named test/suite definition(s) became newly skip/todo/only. Use an issue-linked New-spec marker for new tests/spec todos or "- Test-integrity: intentional #<issue>" for an intentional test change.`
    );
    if (
      metadata.testIntegrity.present &&
      !metadata.testIntegrity.valid &&
      metadata.testIntegrity.error &&
      !blockers.includes(metadata.testIntegrity.error)
    ) {
      blockers.push(metadata.testIntegrity.error);
    }
  } else if (newlyRestricted.length > 0) {
    notices.push(
      `Accepted ${newlyRestricted.length} new skip/todo/only definition(s) with issue-linked metadata.`
    );
  }

  if (
    (removedUnsupportedDefinitions.length > 0 ||
      addedUnsupportedDefinitions.length > 0) &&
    !metadata.testIntegrity.valid
  ) {
    blockers.push(
      `${removedUnsupportedDefinitions.length + addedUnsupportedDefinitions.length} unsupported dynamic/parameterized test registration change(s) cannot be compared safely. Use a supported static title or add "- Test-integrity: intentional #<issue>".`
    );
    if (
      metadata.testIntegrity.error &&
      !blockers.includes(metadata.testIntegrity.error)
    ) {
      blockers.push(metadata.testIntegrity.error);
    }
  } else if (
    removedUnsupportedDefinitions.length > 0 ||
    addedUnsupportedDefinitions.length > 0
  ) {
    notices.push(
      `Accepted ${removedUnsupportedDefinitions.length + addedUnsupportedDefinitions.length} unsupported registration change(s) under issue ${metadata.testIntegrity.issue}.`
    );
  }

  for (const [path, baseFile] of Object.entries(base.files)) {
    const headCount = head.files[path]?.assertionCount ?? 0;
    if (headCount < baseFile.assertionCount) {
      assertionDrops.push({
        path,
        baseCount: baseFile.assertionCount,
        headCount,
        delta: headCount - baseFile.assertionCount,
      });
    }
  }
  if (assertionDrops.length > 0) {
    const removedCount = assertionDrops.reduce(
      (total, { delta }) => total - delta,
      0
    );
    advisories.push(
      `Heuristic only: ${removedCount} recognizable assertion call(s) disappeared across ${assertionDrops.length} test file(s). Review the diff; this is not proof of reduced coverage.`
    );
  }

  for (const [path, headFile] of Object.entries(head.files)) {
    const baseFile = base.files[path];
    for (const { label } of WEAKENING_DIRECTIVES) {
      const delta =
        headFile.weakeningDirectives[label] -
        (baseFile?.weakeningDirectives[label] ?? 0);
      if (delta > 0) {
        addedWeakeningDirectives.push({ path, label, delta });
      }
    }
  }
  for (const { label } of WEAKENING_DIRECTIVES) {
    const additions = addedWeakeningDirectives.filter(
      (entry) => entry.label === label
    );
    if (additions.length === 0) continue;
    const addedCount = additions.reduce((total, { delta }) => total + delta, 0);
    advisories.push(
      `Heuristic only: ${addedCount} additional ${label} directive(s) detected across ${additions.length} test file(s). Review intent; this is not proof of weakened behavior.`
    );
  }

  return {
    passed: blockers.length === 0,
    blockers,
    advisories,
    notices,
    removedDefinitions,
    newlyRestricted,
    unapprovedRestricted,
    removedUnsupportedDefinitions,
    addedUnsupportedDefinitions,
    assertionDrops,
    addedWeakeningDirectives,
    baseAssertionCount: base.assertionCount,
    headAssertionCount: head.assertionCount,
  };
}

function normalizeRepoPath(path) {
  return String(path).replaceAll("\\", "/").replace(/^\.\//, "");
}

function isTestFile(path) {
  const normalized = normalizeRepoPath(path);
  const base = normalized.split("/").pop() ?? "";
  return (
    normalized === "tests" ||
    normalized.startsWith("tests/") ||
    TEST_FILENAME.test(base)
  );
}

function isUnderPrefix(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

// Fires for the exact privacy verification guard below, plus (1) the
// explicit MUTATION_PROOF_ENFORCEMENT_PATHS (before test exclusion, so
// listed tests still fire) and (2) source files under scripts/ and src/lib/ whose
// basename matches GUARD_SENSOR_BASENAME. isTestFile() then excludes
// ordinary tests from (2); that exclusion is correct and must stay —
// being in the enforcement list is not the same as being a named proof.
// Logic moved into a file matching none of these rules is invisible here.
// Example: src/server/auth-guard.ts will silently not fire. Do not widen
// the directories or the basename regex — that is a deliberate scope
// choice.
export function isGuardSensorFile(path) {
  const normalized = normalizeRepoPath(path);
  if (normalized === "tests/unit/data-subject-erasure-verification-closure.test.ts") return true;
  if (MUTATION_PROOF_ENFORCEMENT_PATHS.has(normalized)) return true;
  if (!SOURCE_EXTENSION.test(normalized)) return false;
  if (isTestFile(normalized)) return false;
  if (
    !isUnderPrefix(normalized, "scripts") &&
    !isUnderPrefix(normalized, "src/lib")
  ) {
    return false;
  }
  const base = normalized.split("/").pop() ?? "";
  return GUARD_SENSOR_BASENAME.test(base);
}

function isMutationProofTestFile(path) {
  const base = normalizeRepoPath(path).split("/").pop() ?? "";
  return TEST_FILENAME.test(base);
}

function formatGuardFiles(guardFiles) {
  return guardFiles.join(", ");
}

/**
 * Require a Mutation-proof marker when a guard/sensor file changes.
 *
 * The marker is a stated, reviewable claim that a mutation proof exists
 * for the change. It does not execute the named test inverted; only a
 * mutation run can prove the guard. Issue #1487 tracks making that
 * enforceable.
 *
 * @param {{
 *   changedFiles?: string[],
 *   metadata?: ReturnType<typeof parseQualityMetadata>,
 * }} [input]
 */
export function analyzeMutationProof({
  changedFiles = [],
  metadata = parseQualityMetadata(),
} = {}) {
  const blockers = [];
  const notices = [];
  const guardFiles = [
    ...new Set(
      changedFiles.filter(isGuardSensorFile).map(normalizeRepoPath)
    ),
  ].sort();
  const changedPaths = new Set(changedFiles.map(normalizeRepoPath));
  const marker = metadata.mutationProof ?? emptyMarker();

  if (guardFiles.length === 0) {
    return {
      passed: true,
      blockers,
      advisories: [],
      notices,
      guardFiles,
      namedTestPath: marker.testPath,
    };
  }

  if (!marker.present) {
    blockers.push(
      `Guard/sensor file(s) changed (${formatGuardFiles(guardFiles)}). Add "- Mutation-proof: <what was broken> -> <test file path> #<issue>" to the PR body. The marker is a stated, reviewable claim that a mutation proof exists, not a mutation proof (#1487).`
    );
  } else if (!marker.valid) {
    blockers.push(
      `Guard/sensor file(s) changed (${formatGuardFiles(guardFiles)}). The Mutation-proof marker is a stated, reviewable claim that a mutation proof exists, not a mutation proof (#1487).`
    );
    if (marker.error) blockers.push(marker.error);
  } else {
    const namedTestPath = normalizeRepoPath(marker.testPath);
    if (!isMutationProofTestFile(namedTestPath)) {
      blockers.push(
        `Mutation-proof marker names "${namedTestPath}", which is not a test file. The named path must be a test file so the stated claim is reviewable.`
      );
    } else if (!changedPaths.has(namedTestPath)) {
      blockers.push(
        `Mutation-proof marker names "${namedTestPath}", which is not in this PR's changed files. The named test file must also be in the diff so the stated claim is reviewable.`
      );
    } else {
      notices.push(
        `Accepted stated, reviewable claim that a mutation proof exists for ${namedTestPath} under issue ${marker.issue}. The marker is not a mutation proof (#1487).`
      );
    }
  }

  return {
    passed: blockers.length === 0,
    blockers,
    advisories: [],
    notices,
    guardFiles,
    namedTestPath: marker.testPath,
  };
}

function gitShowRevisionFile(revision, path, cwd) {
  try {
    return execFileSync("git", ["show", `${revision}:${path}`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      cwd,
    });
  } catch {
    return null;
  }
}

function manifestPathsFromText(text) {
  if (text == null) return [];
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed?.paths)) return [];
    return parsed.paths
      .filter((entry) => typeof entry === "string" && entry.trim() !== "")
      .map(normalizeRepoPath);
  } catch {
    return [];
  }
}

/**
 * Trigger set for the Archive-data marker: the manifest itself, plus every
 * path listed in the manifest at base and at head. A PR can add a brand-new
 * archive path; the set is the union of both sides so that file still fires.
 *
 * Missing or unparseable manifest content at a revision contributes no
 * `paths` entries (do not crash; do not "trigger everything"). The manifest
 * path is always included regardless of parse success.
 *
 * @param {string} base
 * @param {string} head
 * @param {{ cwd?: string }} [options]
 * @returns {string[]}
 */
export function resolveArchiveDataTriggerPaths(base, head, { cwd } = {}) {
  validateRevisionReference(base);
  validateRevisionReference(head);
  const trigger = new Set([ARCHIVE_DATA_MANIFEST_PATH]);
  for (const revision of [base, head]) {
    const text = gitShowRevisionFile(
      revision,
      ARCHIVE_DATA_MANIFEST_PATH,
      cwd
    );
    for (const path of manifestPathsFromText(text)) {
      trigger.add(path);
    }
  }
  return [...trigger].sort();
}

const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const SYMLINK_MODE = "120000";

/**
 * Parse one `git ls-tree <rev> -- <path>` line into `{ mode, oid }`.
 * Format: `<mode> SP <type> SP <object> TAB <file>`.
 */
function gitLsTreeEntry(revision, path, cwd) {
  try {
    const out = execFileSync(
      "git",
      ["ls-tree", revision, "--", path],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd }
    );
    const line = out.split("\n").find((entry) => entry.trim() !== "");
    if (!line) return null;
    const tab = line.indexOf("\t");
    const meta = (tab === -1 ? line : line.slice(0, tab)).trim();
    const [mode, , oid] = meta.split(/\s+/);
    if (!mode || !oid) return null;
    return { mode, oid };
  } catch {
    return null;
  }
}

/**
 * One-hop join of a symlink blob onto its parent path. `posix.normalize`
 * collapses `.`/`..`; `normalizeRepoPath` does not, and is applied after
 * only for backslash / leading-`./` stripping.
 *
 * A join that escapes the repo root (or cannot be read) is a resolution
 * failure — callers must fail closed rather than skip the path.
 *
 * @returns {{ escaped: true } | { escaped: false, resolved: string }}
 */
function resolveSymlinkTargetPath(entryPath, head, cwd) {
  const target = gitShowRevisionFile(head, entryPath, cwd);
  if (target == null) {
    return { escaped: true };
  }
  if (posixPath.isAbsolute(target)) {
    return { escaped: true };
  }
  const joined = posixPath.normalize(
    posixPath.join(posixPath.dirname(entryPath), target)
  );
  if (
    joined === ".." ||
    joined.startsWith("../") ||
    posixPath.isAbsolute(joined)
  ) {
    return { escaped: true };
  }
  return { escaped: false, resolved: normalizeRepoPath(joined) };
}

/**
 * Flag a trigger path that is a non-regular git entry *at head* when this
 * diff is responsible for it.
 *
 * A path that is a regular file at head is never a candidate — including a
 * remediation that replaced a symlink with a tracked file. That path still
 * goes through ordinary changedFiles / marker analysis; it is not exempted
 * and it is not a non-regular blocker.
 *
 * Among candidates (non-regular at head, in `triggerPaths`), flag `P` if any
 * of:
 *   (1) mode or blob-oid differs between base and head (new or repointed)
 *   (2) `P` is the manifest path (unconditional: a symlinked manifest cannot
 *       be parsed, so pre-existing vs new cannot be told apart by content)
 *   (3) `P` is a non-manifest `120000` symlink whose resolved target is in
 *       `changedFiles` (or whose target escapes the repo root — fail closed)
 *
 * A pre-existing, byte-identical, in-repo symlink whose target is not in
 * this diff is not flagged.
 *
 * @param {string} base
 * @param {string} head
 * @param {string[]} triggerPaths
 * @param {{ cwd?: string, changedFiles?: string[] }} [options]
 * @returns {string[]}
 */
export function detectArchiveNonRegularEntries(
  base,
  head,
  triggerPaths,
  { cwd, changedFiles } = {}
) {
  validateRevisionReference(base);
  validateRevisionReference(head);
  const resolvedChangedFiles = Array.isArray(changedFiles)
    ? changedFiles
    : readChangedFiles(base, head, cwd);
  const changedSet = new Set(resolvedChangedFiles.map(normalizeRepoPath));
  const offenders = new Set();
  for (const path of triggerPaths) {
    const headEntry = gitLsTreeEntry(head, path, cwd);
    if (!headEntry || REGULAR_FILE_MODES.has(headEntry.mode)) {
      continue;
    }
    const normalizedPath = normalizeRepoPath(path);
    if (normalizedPath === ARCHIVE_DATA_MANIFEST_PATH) {
      offenders.add(path);
      continue;
    }
    const baseEntry = gitLsTreeEntry(base, path, cwd);
    if (
      !baseEntry ||
      baseEntry.mode !== headEntry.mode ||
      baseEntry.oid !== headEntry.oid
    ) {
      offenders.add(path);
      continue;
    }
    if (headEntry.mode !== SYMLINK_MODE) {
      continue;
    }
    const resolved = resolveSymlinkTargetPath(normalizedPath, head, cwd);
    if (resolved.escaped || changedSet.has(resolved.resolved)) {
      offenders.add(path);
    }
  }
  return [...offenders].sort();
}

function formatArchiveFiles(paths) {
  return paths.join(", ");
}

/**
 * Require an Archive-data marker when a real-content archive file or the
 * seed-real-content manifest changes.
 *
 * The marker is a stated, reviewable claim that the change is intentional.
 * It does not prove the content is real.
 *
 * @param {{
 *   changedFiles?: string[],
 *   triggerPaths?: string[],
 *   metadata?: ReturnType<typeof parseQualityMetadata>,
 * }} [input]
 */
export function analyzeArchiveDataMarker({
  changedFiles = [],
  triggerPaths = [],
  metadata = parseQualityMetadata(),
  nonRegularEntries = [],
} = {}) {
  const blockers = [];
  const notices = [];
  const triggerSet = new Set(triggerPaths.map(normalizeRepoPath));
  const archiveFiles = [
    ...new Set(
      changedFiles
        .map(normalizeRepoPath)
        .filter((path) => triggerSet.has(path))
    ),
  ].sort();
  const marker = metadata.archiveData ?? emptyMarker();

  if (nonRegularEntries.length > 0) {
    blockers.push(
      `Archive-data trigger path(s) are not regular files: ${formatArchiveFiles(
        [...nonRegularEntries].sort()
      )}. A symlinked (or otherwise non-regular) manifest or archive path can route a real content change through a path this sensor never sees change. Replace it with a regular tracked file; no Archive-data marker can satisfy this.`
    );
  }

  if (archiveFiles.length === 0) {
    return {
      passed: blockers.length === 0,
      blockers,
      advisories: [],
      notices,
      archiveFiles,
    };
  }

  if (!marker.present) {
    blockers.push(
      `Archive-data file(s) changed (${formatArchiveFiles(archiveFiles)}). Add "- Archive-data: intentional #<issue>" to the PR body. The marker is a stated, reviewable claim that the archive-data change is intentional, not proof the content is real.`
    );
  } else if (!marker.valid) {
    blockers.push(
      `Archive-data file(s) changed (${formatArchiveFiles(archiveFiles)}). The Archive-data marker is a stated, reviewable claim that the archive-data change is intentional, not proof the content is real.`
    );
    if (marker.error) blockers.push(marker.error);
  } else {
    notices.push(
      `Accepted stated, reviewable Archive-data claim under issue ${marker.issue}. The marker does not itself prove content is real.`
    );
  }

  return {
    passed: blockers.length === 0,
    blockers,
    advisories: [],
    notices,
    archiveFiles,
  };
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!["--base", "--head", "--event", "--body-file"].includes(argument)) {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${argument} requires a value.`);
    }
    options[argument.slice(2)] = value;
    index += 1;
  }
  return options;
}

export function comparisonInputFromEvent(event) {
  if (!event?.pull_request?.base?.sha || !event?.pull_request?.head?.sha) {
    throw new Error(
      "Agent quality sensors require a GitHub pull_request event or explicit --base and --head refs."
    );
  }
  return {
    base: event.pull_request.base.sha,
    head: event.pull_request.head.sha,
    body: event.pull_request.body ?? "",
    repository: event.repository?.full_name ?? "",
    prNumber: event.pull_request.number ?? null,
  };
}

function validateRevisionReference(reference) {
  if (
    typeof reference !== "string" ||
    reference.startsWith("-") ||
    !/^[A-Za-z0-9._/-]+$/.test(reference) ||
    reference.includes("..")
  ) {
    throw new Error(`Unsafe Git revision: ${reference}`);
  }
}

function gitText(arguments_) {
  return execFileSync("git", arguments_, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function requireFullCommit(value, label) {
  const resolved = value.trim();
  if (!/^[0-9a-f]{40}$/i.test(resolved)) {
    throw new Error(`${label} did not resolve to a full commit SHA.`);
  }
  return resolved;
}

export function resolveComparisonCommits(
  baseReference,
  headReference,
  runGit = gitText
) {
  validateRevisionReference(baseReference);
  validateRevisionReference(headReference);
  const eventBase = requireFullCommit(
    runGit([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${baseReference}^{commit}`,
    ]),
    "Base revision"
  );
  const head = requireFullCommit(
    runGit([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${headReference}^{commit}`,
    ]),
    "Head revision"
  );
  const base = requireFullCommit(
    runGit(["merge-base", eventBase, head]),
    "Base/head merge-base"
  );
  return { eventBase, base, head };
}

/**
 * Parse `git diff --name-status -M -z` output into changed paths.
 * Rename (`R*`) records contribute BOTH the source and the destination
 * so a guard file renamed away from the basename signal still fires
 * the check.
 *
 * Copy (`C*`) records share git's two-path layout with renames, so the
 * parser consumes them the same way if they appear. Production invokes
 * git with `-M` only (not `-C` / `--find-copies-harder`), so copy
 * records are never emitted. That branch is untested and not reachable
 * in production; do not treat it as coverage.
 *
 * @param {string} output
 * @returns {string[]}
 */
export function pathsFromDiffNameStatus(output) {
  const tokens = String(output).split("\0");
  const paths = [];
  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index];
    if (!status) {
      index += 1;
      continue;
    }
    const code = status[0];
    // `C` is untested and not reachable in production (git is invoked
    // with `-M`, not `-C`). Kept only so a stray two-path record would
    // not desynchronize the parser.
    if (code === "R" || code === "C") {
      const source = tokens[index + 1];
      const destination = tokens[index + 2];
      if (source) paths.push(source);
      if (destination) paths.push(destination);
      index += 3;
      continue;
    }
    const path = tokens[index + 1];
    if (path) paths.push(path);
    index += 2;
  }
  return paths;
}

function readChangedFiles(base, head, cwd) {
  const output = execFileSync(
    "git",
    ["diff", "--name-status", "-M", "-z", "--end-of-options", base, head],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, cwd }
  );
  return pathsFromDiffNameStatus(output);
}

function readRevisionFiles(revision, prefix) {
  const names = execFileSync(
    "git",
    ["ls-tree", "-r", "-z", "--name-only", revision, "--", prefix],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  )
    .split("\0")
    .filter((path) => path && SOURCE_EXTENSION.test(path));
  const files = {};
  for (const path of names) {
    files[path] = execFileSync("git", ["show", `${revision}:${path}`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  }
  return files;
}

export function loadComparison(argv, env = process.env) {
  const options = parseArguments(argv);
  const eventPath = options.event ?? env.GITHUB_EVENT_PATH;
  const event = eventPath ? JSON.parse(readFileSync(eventPath, "utf8")) : null;
  const eventInput = event ? comparisonInputFromEvent(event) : {};
  const revisions = resolveComparisonCommits(
    options.base ?? eventInput.base,
    options.head ?? eventInput.head
  );
  const body = options["body-file"]
    ? readFileSync(options["body-file"], "utf8")
    : (eventInput.body ?? "");
  const repository = eventInput.repository ?? env.GITHUB_REPOSITORY ?? "";

  return {
    ...revisions,
    body,
    repository,
    prNumber: eventInput.prNumber ?? null,
    baseTestFiles: readRevisionFiles(revisions.base, "tests"),
    headTestFiles: readRevisionFiles(revisions.head, "tests"),
    changedFiles: readChangedFiles(revisions.base, revisions.head),
  };
}

function workflowEscape(value) {
  return String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

function definitionLabel(definition) {
  return `${definition.path}:${definition.line} ${definition.callee}("${definition.title}") [${definition.modifier}]`;
}

export function reportAnalysis(title, analysis, details = []) {
  console.log(`${title}: ${analysis.passed ? "PASS" : "FAIL"}`);
  for (const notice of analysis.notices) {
    console.log(`NOTICE: ${notice}`);
  }
  for (const advisory of analysis.advisories) {
    console.log(`ADVISORY: ${advisory}`);
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log(`::warning::${workflowEscape(advisory)}`);
    }
  }
  for (const blocker of analysis.blockers) {
    console.error(`BLOCKER: ${blocker}`);
    if (process.env.GITHUB_ACTIONS === "true") {
      console.error(`::error::${workflowEscape(blocker)}`);
    }
  }
  for (const [label, definitions] of details) {
    for (const definition of definitions) {
      console.log(`${label}: ${definitionLabel(definition)}`);
    }
  }
}
