/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { declarationSourceText } from "./source-comment-directive-guard.mjs";
import { requirePinnedCommits } from "./lib/pinned-history.mjs";
import {
  APPROVED_TRACK_ENTRIES,
  APPROVED_TRACK_EXPORTS,
  BARREL_PATH,
  MODULE_LINE_CAP,
  MODULE_DIR,
  assessParseDiagnostics,
  assertBarrelExportsResolve,
  checkLayout,
  countLines,
  evaluateSources,
  exportedNamesInOrder,
  importGraph,
  loadWorkspaceFiles,
  parseTopLevel,
  readPinnedBase,
} from "./check-mcp-handlers-split.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The commit this lane was cut from. Pinned on purpose: a merge-base read
// turns main red once the split merges (#372, #376).
const PINNED_BASE_SHA = "c0bb334addb01272f5a2cf6b48731c9d8080822a";

// The reviewed source of the #142 updateEvent declaration. Keep this immutable:
// origin/main advances after review and shallow local clones may not contain it.
const PINNED_CFP_BASE_SHA = "01f407c75aed0f0a00e56d81cfd8387ad2a25a0f";

// Public names of src/lib/mcp-tools/handlers.ts at PINNED_BASE_SHA, in source
// order. Generated from that blob before the split. The test re-reads the blob.
const EXPECTED_EXPORTS = [
  "whoami",
  "getEventInfo",
  "listSessions",
  "listSpeakers",
  "getRegistrationStatus",
  "searchFaq",
  "getVenueInfo",
  "listSponsors",
  "listSavedSegments",
  "evaluateSavedSegment",
  "updateSpeaker",
  "listCfpSubmissions",
  "setCfpStatus",
  "updateEvent",
  "updateEventPageConfigTool",
  "updateOrganizationHomepageTool",
  "addHomepageSectionTool",
  "setHomepageOrderTool",
  "updateHomepageSectionConfigTool",
  "updateEventTravelContentTool",
  "createSession",
  "updateSession",
  "TRACK_MARKETING_DESCRIPTION_MAX",
  "listTracks",
  "updateTrack",
  "upsertFaq",
  "listAllEvents",
  "createEvent",
  "createApiKeyTool",
];
const EXPECTED_LIVE_EXPORTS = [...EXPECTED_EXPORTS, ...APPROVED_TRACK_EXPORTS];

function assertFrozenLiveExports(files) {
  const live = assertBarrelExportsResolve(files);
  assert.equal(live.ok, true, live.error);
  assert.deepEqual([...live.names].sort(), [...EXPECTED_LIVE_EXPORTS].sort());
  assert.equal(new Set(live.names).size, live.names.length);
}

function gitRunner(args) {
  try {
    return {
      code: 0,
      stdout: execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      }),
    };
  } catch (error) {
    return {
      code: 1,
      stdout: "",
      stderr: String(error.stderr || error.message),
      error: String(error.message),
    };
  }
}

function runCli(args) {
  return spawnSync(process.execPath, ["scripts/check-mcp-handlers-split.mjs", ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("identical declarations pass, including trailing whitespace and CRLF", () => {
  const base = "export function alpha() {\n  return 1;  \r\n}\r\n";
  const after = "export function alpha() {\n  return 1;\n}\n";
  const result = evaluateSources(base, [{ name: "src/lib/mcp-tools/handlers/reads.ts", source: after }]);
  assert.equal(result.status, "ok");
  assert.equal(result.baseCount, 1);
  assert.deepEqual(result.names, ["alpha"]);
});

test("comment-only declaration edits pass while executable edits still fail", () => {
  const base = `function compilePattern() {
  // Historical explanation.
  return 1;
}
`;
  const commentOnly = `function compilePattern() {
  // Explain the current invariant.
  return 1;
}
`;
  const same = evaluateSources(base, [
    { name: "src/lib/mcp-tools/handlers/reads.ts", source: commentOnly },
  ]);
  assert.equal(same.status, "ok");

  const changed = evaluateSources(base, [
    {
      name: "src/lib/mcp-tools/handlers/reads.ts",
      source: commentOnly.replace("return 1", "return 2"),
    },
  ]);
  assert.equal(changed.status, "mismatch");

  for (const [before, after] of [
    ["function value() { return\n1; }", "function value() { return 1; }"],
    ["function value() { return /a\\/\\/b/; }", "function value() { return /a\\/\\/c/; }"],
    ["function value() { return `a ${1} // first`; }", "function value() { return `a ${1} // second`; }"],
  ]) {
    const result = evaluateSources(before, [
      { name: "src/lib/mcp-tools/handlers/reads.ts", source: after },
    ]);
    assert.equal(result.status, "mismatch");
  }
});

test("a one-character body change names the declaration and still parses", () => {
  const base = "function compilePattern() {\n  return 1;\n}\n";
  const after = "function compilePattern() {\n  return 2;\n}\n";
  const parsed = parseTopLevel("src/lib/mcp-tools/handlers/reads.ts", after);
  assert.equal(parsed.ok, true, parsed.error);
  const result = evaluateSources(base, [{ name: "src/lib/mcp-tools/handlers/reads.ts", source: after }]);
  assert.equal(result.status, "mismatch");
  assert.equal(result.baseCount, 1);
  assert.ok(result.problems.some((problem) => problem.includes("compilePattern")));
  assert.ok(!result.problems.some((problem) => problem.includes("CANNOT EVALUATE")));
});

test("formatting spaces preserve declarations but string contents still differ", () => {
  const base = "function alpha() {\n  return 1;\n}\n";
  const spaced = evaluateSources(base, [
    { name: "a.ts", source: "function alpha() {\n  return  1;\n}\n" },
  ]);
  assert.equal(spaced.status, "ok");
  const literal = evaluateSources('function alpha() { return "a b"; }', [
    { name: "a.ts", source: 'function alpha() { return "a  b"; }' },
  ]);
  assert.equal(literal.status, "mismatch");
  const trailing = evaluateSources(base, [
    { name: "a.ts", source: "function alpha() {  \n  return 1;\t\n}\n" },
  ]);
  assert.equal(trailing.status, "ok");
});

test("JSDoc and line-comment edits preserve executable declarations", () => {
  const base = "/** secret */\nfunction alpha() {\n  return 1;\n}\n";
  const editedDoc = "/** secrex */\nfunction alpha() {\n  return 1;\n}\n";
  const parsed = parseTopLevel("a.ts", editedDoc);
  assert.equal(parsed.ok, true, parsed.error);
  const docResult = evaluateSources(base, [{ name: "a.ts", source: editedDoc }]);
  assert.equal(docResult.status, "ok");

  // Both comment forms are excluded from the executable comparison.
  const commented = evaluateSources(base, [
    { name: "a.ts", source: "// banner\n/** secret */\nfunction alpha() {\n  return 1;\n}\n" },
  ]);
  assert.equal(commented.status, "ok");
});

test("a new declaration, a missing declaration, and a duplicate are mismatches", () => {
  const base = "const A = 1;\nfunction b() {}\n";
  const added = evaluateSources(base, [
    { name: "src/lib/mcp-tools/handlers.ts", source: "const A = 1;\nfunction b() {}\nfunction extra() {}\n" },
  ]);
  assert.equal(added.status, "mismatch");
  assert.ok(added.problems.some((problem) => problem.includes("extra")));

  const missing = evaluateSources(base, [
    { name: "src/lib/mcp-tools/handlers.ts", source: "const A = 1;\n" },
  ]);
  assert.equal(missing.status, "mismatch");
  assert.ok(missing.problems.some((problem) => problem.includes("b")));

  const duplicated = evaluateSources(base, [
    { name: "src/lib/mcp-tools/handlers.ts", source: "const A = 1;\nfunction b() {}\n" },
    { name: "src/lib/mcp-tools/handlers/reads.ts", source: "function b() {}\n" },
  ]);
  assert.equal(duplicated.status, "mismatch");
  assert.ok(duplicated.problems.some((problem) => problem.includes("b") && problem.includes("2")));
});

test("a const that becomes a let is a mismatch", () => {
  const result = evaluateSources("const A = 1;\n", [
    { name: "a.ts", source: "let A = 1;\n" },
  ]);
  assert.equal(result.status, "mismatch");
  assert.ok(result.problems.some((problem) => problem.includes("kind const became let")));
});

test("imports and re-exports are not new declarations", () => {
  const base = "function compilePattern() {\n  return 1;\n}\n";
  const after = `import type { NextRequest } from "next/server";
function compilePattern() {
  return 1;
}
export { compilePattern };
`;
  const result = evaluateSources(base, [{ name: "src/lib/mcp-tools/handlers/reads.ts", source: after }]);
  assert.equal(result.status, "ok");
  assert.equal(parseTopLevel("a.ts", after).declarations.length, 1);
});

test("classified kinds match and an unclassified statement cannot evaluate", () => {
  const kinds = `interface I { x: number }
type T = number;
class C {}
enum E { A }
function f() {}
const c = 1;
let l = 2;
var v = 3;
`;
  const parsed = parseTopLevel("k.ts", kinds);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(
    parsed.declarations.map((decl) => decl.kind),
    ["interface", "type", "class", "enum", "function", "const", "let", "var"],
  );
  assert.equal(evaluateSources(kinds, [{ name: "k.ts", source: kinds }]).status, "ok");

  const namespace = parseTopLevel("n.ts", "namespace N { export const x = 1 }\n");
  assert.equal(namespace.ok, false);
  assert.match(namespace.error, /unclassified/);
  assert.equal(
    evaluateSources("namespace N { export const x = 1 }\n", [
      { name: "n.ts", source: "namespace N { export const x = 1 }\n" },
    ]).status,
    "cannot-evaluate",
  );
});

test("an unparseable file, an empty base, and a missing file list cannot evaluate", () => {
  const broken = evaluateSources("function {\n", [{ name: "a.ts", source: "function {\n" }]);
  assert.equal(broken.status, "cannot-evaluate");
  assert.match(broken.error, /cannot parse/);

  const empty = evaluateSources("import { x } from \"./x\";\n", [
    { name: "a.ts", source: "import { x } from \"./x\";\n" },
  ]);
  assert.equal(empty.status, "cannot-evaluate");
  assert.equal(empty.baseCount, 0);

  const noFiles = evaluateSources("function a() {}\n", []);
  assert.equal(noFiles.status, "cannot-evaluate");
  assert.match(noFiles.error, /no after files/);
});

test("export *, renamed exports, multi-declarators, binding patterns, and defaults cannot evaluate", () => {
  for (const [source, pattern] of [
    ["export * from \"./reads\";\n", /export \*/],
    ["export { whoami as me } from \"./reads\";\n", /renamed export/],
    ["const A = 1, B = 2;\n", /multi-declarator/],
    ["const { A } = { A: 1 };\n", /non-identifier/],
    ["export default function a() { return 1; }\n", /default export/],
    ["export default 1;\n", /default export/],
    // An anonymous function declaration is not a named binding. TypeScript
    // rejects it at parse time, which is still cannot-evaluate.
    ["function () { return 1; }\n", /cannot parse/],
  ]) {
    const parsed = parseTopLevel("a.ts", source);
    assert.equal(parsed.ok, false, source);
    assert.match(parsed.error, pattern);
    const compared = evaluateSources(source, [{ name: "a.ts", source }]);
    assert.equal(compared.status, "cannot-evaluate", source);
  }
});

test("a local export list that names an undeclared binding cannot evaluate", () => {
  const source = "export { missing };\nfunction other() { return 1; }\n";
  const parsed = parseTopLevel("a.ts", source);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.declarations.map((decl) => decl.name), ["other"]);
  const result = evaluateSources("function other() { return 1; }\n", [{ name: "a.ts", source }]);
  assert.equal(result.status, "cannot-evaluate");
  assert.match(result.error, /missing/);
});

test("the parser diagnostic list is required", () => {
  const sourceFile = ts.createSourceFile("x.ts", "export const a = 1;\n", ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  delete sourceFile.parseDiagnostics;
  const missing = assessParseDiagnostics(sourceFile, "x.ts");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /did not report diagnostics/);

  const broken = ts.createSourceFile("x.ts", "export const = ;\n", ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const unparsed = assessParseDiagnostics(broken, "x.ts");
  assert.equal(unparsed.ok, false);
  assert.match(unparsed.error, /cannot parse/);
});

test("readPinnedBase asks git only for that blob", () => {
  const calls = [];
  const text = readPinnedBase(PINNED_BASE_SHA, (args) => {
    calls.push(args);
    assert.deepEqual(args, ["show", `${PINNED_BASE_SHA}:${BARREL_PATH}`]);
    return { code: 0, stdout: "export function a() { return 1; }\n" };
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "show");
  assert.equal(text.includes("merge-base"), false);
  assert.match(text, /function a/);
});

test("a bad sha, a failed git show, and empty output throw instead of matching", () => {
  assert.throws(
    () => readPinnedBase("abc", () => {
      throw new Error("runner should not be called");
    }),
    /40-character hex sha/,
  );
  assert.throws(
    () => readPinnedBase(PINNED_BASE_SHA, () => ({ code: 128, stderr: "fatal: bad" })),
    /git show/,
  );
  assert.throws(
    () => readPinnedBase(PINNED_BASE_SHA, () => ({ code: 0, stdout: "" })),
    /empty/,
  );
  assert.throws(() => readPinnedBase("0".repeat(40), gitRunner), /git show/);
});

test("the cli refuses to guess a base", () => {
  const missing = runCli([]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /CANNOT EVALUATE/);
  assert.doesNotMatch(missing.stdout, /\nok\n?$/);

  const short = runCli(["--base", "c0bb334a"]);
  assert.equal(short.status, 2);
  assert.match(short.stderr, /CANNOT EVALUATE/);
  assert.match(short.stderr, /40-character/);
});

test("direct, chained, and missing re-exports resolve or fail closed", () => {
  const reads = "export function whoami() { return 1; }\n";
  const direct = assertBarrelExportsResolve([
    { name: BARREL_PATH, source: "export { whoami } from \"./handlers/reads\";\n" },
    { name: "src/lib/mcp-tools/handlers/reads.ts", source: reads },
  ]);
  assert.equal(direct.ok, true, direct.error);
  assert.deepEqual(direct.names, ["whoami"]);

  const chained = assertBarrelExportsResolve([
    { name: BARREL_PATH, source: "export { whoami } from \"./handlers/a\";\n" },
    { name: "src/lib/mcp-tools/handlers/a.ts", source: "export { whoami } from \"./b\";\n" },
    { name: "src/lib/mcp-tools/handlers/b.ts", source: reads },
  ]);
  assert.equal(chained.ok, true, chained.error);

  const missing = assertBarrelExportsResolve([
    { name: BARREL_PATH, source: "export { whoami } from \"./handlers/reads\";\n" },
    { name: "src/lib/mcp-tools/handlers/reads.ts", source: "export function other() { return 1; }\n" },
  ]);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /whoami/);

  const cycled = assertBarrelExportsResolve([
    { name: BARREL_PATH, source: "export { whoami } from \"./handlers/a\";\n" },
    { name: "src/lib/mcp-tools/handlers/a.ts", source: "export { whoami } from \"./b\";\n" },
    { name: "src/lib/mcp-tools/handlers/b.ts", source: "export { whoami } from \"./a\";\n" },
  ]);
  assert.equal(cycled.ok, false);
  assert.match(cycled.error, /cycle/);

  const bridged = assertBarrelExportsResolve([
    {
      name: BARREL_PATH,
      source: "const SPEAKER_FIELDS = { a: 1 };\nexport { SPEAKER_FIELDS };\n",
    },
  ]);
  assert.equal(bridged.ok, true, bridged.error);
  assert.deepEqual(bridged.names, ["SPEAKER_FIELDS"]);
});

test("import cycles are read from import statements, including import() and the barrel", () => {
  const cycle = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "import { b } from \"./b\";\nexport function a() { return b(); }\n",
    },
    {
      name: "src/lib/mcp-tools/handlers/b.ts",
      source: "import { a } from \"./a\";\nexport function b() { return a(); }\n",
    },
  ]);
  assert.equal(cycle.ok, true, cycle.error);
  assert.ok(cycle.cycles.length >= 1);
  assert.match(cycle.cycles[0], /a\.ts/);

  const longer = importGraph([
    { name: "src/lib/mcp-tools/handlers/a.ts", source: "import { b } from \"./b\";\nexport function a() {}\n" },
    { name: "src/lib/mcp-tools/handlers/b.ts", source: "import { c } from \"./c\";\nexport function b() {}\n" },
    { name: "src/lib/mcp-tools/handlers/c.ts", source: "import { a } from \"./a\";\nexport function c() {}\n" },
  ]);
  assert.equal(longer.ok, true, longer.error);
  assert.ok(longer.cycles.some((entry) => entry.includes("c.ts")));

  const acyclic = importGraph([
    { name: "src/lib/mcp-tools/handlers/a.ts", source: "import { b } from \"./b\";\nexport function a() {}\n" },
    { name: "src/lib/mcp-tools/handlers/b.ts", source: "export function b() { return 1; }\n" },
  ]);
  assert.equal(acyclic.ok, true, acyclic.error);
  assert.deepEqual(acyclic.cycles, []);

  const throughBarrel = importGraph([
    { name: BARREL_PATH, source: "export { a } from \"./handlers/a\";\n" },
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "import { a } from \"../handlers\";\nexport function a() { return 1; }\n",
    },
  ]);
  assert.equal(throughBarrel.ok, true, throughBarrel.error);
  assert.ok(throughBarrel.cycles.length >= 1);

  const dynamic = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "export function a() { return import(\"./b.js\"); }\n",
    },
    {
      name: "src/lib/mcp-tools/handlers/b.ts",
      source: "import { a } from \"./a\";\nexport function b() { return a(); }\n",
    },
  ]);
  assert.equal(dynamic.ok, true, dynamic.error);
  assert.ok(dynamic.cycles.length >= 1);

  const typeOnly = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "import type { B } from \"./b\";\nexport function a() { return 1; }\n",
    },
    {
      name: "src/lib/mcp-tools/handlers/b.ts",
      source: "import type { A } from \"./a\";\nexport interface B { n: number }\nexport type A = number;\n",
    },
  ]);
  assert.equal(typeOnly.ok, true, typeOnly.error);
  assert.ok(typeOnly.cycles.length >= 1);

  const external = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "import { prisma } from \"../../db\";\nexport async function a() { await import(\"next/cache\"); return prisma; }\n",
    },
  ]);
  assert.equal(external.ok, true, external.error);
  assert.deepEqual(external.cycles, []);
});

test("a non-literal import() or require(), or a missing sibling, cannot evaluate the graph", () => {
  const dynamic = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "export function a(name: string) { return import(name); }\n",
    },
  ]);
  assert.equal(dynamic.ok, false);
  assert.match(dynamic.error, /non-literal import\(\)/);

  const required = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "export function a(name: string) { return require(name); }\n",
    },
  ]);
  assert.equal(required.ok, false);
  assert.match(required.error, /non-literal require\(\)/);

  const bare = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "export function a() { return import(); }\n",
    },
  ]);
  assert.equal(bare.ok, false);
  assert.match(bare.error, /no specifier/);

  const missing = importGraph([
    {
      name: "src/lib/mcp-tools/handlers/a.ts",
      source: "import { z } from \"./missing\";\nexport function a() { return z; }\n",
    },
  ]);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /does not resolve/);
});

test("the 500-line cap counts a last line without a newline and ignores the barrel", () => {
  const exact = `${"const a = 1;\n".repeat(MODULE_LINE_CAP)}`;
  const atCap = countLines(exact, "mod.ts");
  assert.equal(atCap.ok, true);
  assert.equal(atCap.lines, MODULE_LINE_CAP);

  const noNewline = Array.from({ length: MODULE_LINE_CAP + 1 }, () => "a").join("\n");
  const over = countLines(noNewline, "mod.ts");
  assert.equal(over.ok, true);
  assert.equal(over.lines, MODULE_LINE_CAP + 1);

  const empty = countLines("", "mod.ts");
  assert.equal(empty.ok, false);
  assert.match(empty.error, /empty/);

  const layout = checkLayout([
    {
      name: BARREL_PATH,
      source: `export function only() { return 1; }\n${"// pad\n".repeat(MODULE_LINE_CAP + 50)}`,
    },
    { name: "src/lib/mcp-tools/handlers/reads.ts", source: exact },
  ]);
  assert.equal(layout.ok, true, layout.error);
  assert.deepEqual(layout.overCap, []);
  assert.equal(layout.moduleCount, 1);

  const tooBig = checkLayout([
    { name: BARREL_PATH, source: "export { a } from \"./handlers/reads\";\n" },
    { name: "src/lib/mcp-tools/handlers/reads.ts", source: `${exact}const b = 2;\n` },
  ]);
  assert.equal(tooBig.ok, true, tooBig.error);
  assert.equal(tooBig.overCap.length, 1);
  assert.equal(tooBig.overCap[0].lines, MODULE_LINE_CAP + 1);
});

test("a one-character change to the real whoami declaration is a mismatch and still parses", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  const target = files.find((file) => file.source.includes("Date.now()) / 1000)"));
  assert.ok(target, "whoami body is missing from the workspace");
  const mutatedSource = target.source.replace("Date.now()) / 1000)", "Date.now()) / 1001)");
  assert.notEqual(mutatedSource, target.source);
  const parsed = parseTopLevel(target.name, mutatedSource);
  assert.equal(parsed.ok, true, parsed.error);
  const result = evaluateSources(
    base,
    files.map((file) => (file.name === target.name ? { ...file, source: mutatedSource } : file)),
  );
  assert.equal(result.status, "mismatch");
  assert.equal(result.baseCount, 44);
  assert.ok(result.problems.some((problem) => problem.startsWith("mismatch: whoami ")));

  const docSource = target.source.replace("nothing secret", "nothing secrex");
  const docParsed = parseTopLevel(target.name, docSource);
  assert.equal(docParsed.ok, true, docParsed.error);
  const docResult = evaluateSources(
    base,
    files.map((file) => (file.name === target.name ? { ...file, source: docSource } : file)),
  );
  assert.notEqual(docSource, target.source);
  assert.equal(docResult.status, "ok");

  const trailingSource = target.source.replace("Date.now()) / 1000))", "Date.now()) / 1000))  ");
  const trailing = evaluateSources(
    base,
    files.map((file) => (file.name === target.name ? { ...file, source: trailingSource } : file)),
  );
  assert.equal(trailing.status, "ok");
});

test("the frozen export list is the pinned blob and the live barrel", (t) => {
  assert.equal(PINNED_BASE_SHA, "c0bb334addb01272f5a2cf6b48731c9d8080822a");
  assert.match(PINNED_BASE_SHA, /^[0-9a-f]{40}$/);
  const files = loadWorkspaceFiles(root);
  const live = assertBarrelExportsResolve(files);
  assert.equal(live.ok, true, live.error);
  assert.deepEqual([...live.names].sort(), [...EXPECTED_LIVE_EXPORTS].sort());
  assert.equal(new Set(live.names).size, live.names.length);

  const barrel = files.find((file) => file.name === BARREL_PATH);
  const star = `${barrel.source}\nexport * from "./handlers/reads";\n`;
  const starred = exportedNamesInOrder(BARREL_PATH, star);
  assert.equal(starred.ok, false);
  assert.match(starred.error, /export \*/);

  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const fromBlob = exportedNamesInOrder(BARREL_PATH, base);
  assert.equal(fromBlob.ok, true, fromBlob.error);
  assert.deepEqual(fromBlob.names, EXPECTED_EXPORTS);
});

test("the repo tree matches the pinned handler declarations", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const result = runCli(["--base", PINNED_BASE_SHA]);
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /^base-declarations: 44$/m);
  assert.match(result.stdout, /^handler-modules: \d+$/m);
  assert.match(result.stdout, /\nok\n$/);
  assert.doesNotMatch(result.stdout, /^cycle: /m);
  assert.doesNotMatch(result.stdout, /^line-cap: /m);
  assert.doesNotMatch(result.stdout, /^mismatch: /m);
  const names = result.stdout
    .split("\n")
    .filter((line) => line && line !== "ok" && !line.startsWith("base-declarations:") && !line.startsWith("handler-modules:"));
  assert.equal(names.length, 44);
  assert.equal(new Set(names).size, 44);
});

test("the barrel keeps no implementation declarations and every module is at most 500 lines", () => {
  const files = loadWorkspaceFiles(root);
  const barrel = files.find((file) => file.name === BARREL_PATH);
  assert.ok(barrel);
  const parsed = parseTopLevel(barrel.name, barrel.source);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(
    parsed.declarations.map((decl) => decl.name),
    [],
  );
  assert.equal(parsed.reexports.length, EXPECTED_LIVE_EXPORTS.length);
  assert.equal(parsed.exportNames.length, EXPECTED_LIVE_EXPORTS.length);
  assert.deepEqual([...parsed.exportNames].sort(), [...EXPECTED_LIVE_EXPORTS].sort());
  const expectedFiles = [
    "cfp.ts",
    "events.ts",
    "faq.ts",
    "homepage-sections.ts",
    "organization-homepage.ts",
    "page-config.ts",
    "reads.ts",
    "segments.ts",
    "sessions.ts",
    "speakers.ts",
    "system.ts",
    "tracks.ts",
    "travel.ts",
  ];
  const modules = files.filter((file) => file.name.startsWith("src/lib/mcp-tools/handlers/"));
  assert.deepEqual(
    modules.map((file) => file.name.split("/").pop()),
    expectedFiles,
  );
  const countedBarrel = countLines(barrel.source, barrel.name);
  assert.equal(countedBarrel.ok, true, countedBarrel.error);
  assert.ok(countedBarrel.lines <= MODULE_LINE_CAP, `barrel has ${countedBarrel.lines} lines`);
  for (const file of modules) {
    const counted = countLines(file.source, file.name);
    assert.equal(counted.ok, true, counted.error);
    assert.ok(counted.lines <= MODULE_LINE_CAP, `${file.name} has ${counted.lines} lines`);
    assert.ok(counted.lines > 0);
  }
  const graph = importGraph(files);
  assert.equal(graph.ok, true, graph.error);
  assert.deepEqual(graph.cycles, []);
});


test("moved declarations preserve every eslint and TypeScript directive verbatim", () => {
  for (const directive of ["// eslint-disable-next-line no-console -- reason", "/* eslint-disable no-console */", "// eslint-disable-line no-console", "/* eslint-enable no-console */", "// @ts-ignore -- reason", "// @ts-expect-error -- reason", "// @ts-check", "// @ts-nocheck"]) {
    const plain = "function alpha() {\n  return 1;\n}\n";
    const guarded = `function alpha() {\n  ${directive}\n  return 1;\n}\n`;
    assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: guarded }]).status, "ok");
    assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: plain }]).status, "mismatch", `removed ${directive}`);
    assert.equal(evaluateSources(plain, [{ name: "part.ts", source: guarded }]).status, "mismatch", `added ${directive}`);
    if (directive.includes("reason")) assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: guarded.replace("reason", "changed reason") }]).status, "mismatch", "directive explanation changed");
  }
});

test('the exact #142 updateEvent exception rejects stale, broad, and unrelated drift', (t) => {
  assert.match(PINNED_CFP_BASE_SHA, /^[0-9a-f]{40}$/);
  if (!requirePinnedCommits(t, [PINNED_CFP_BASE_SHA], { cwd: root })) return;
  const file = 'src/lib/mcp-tools/handlers/events.ts';
  const before = execFileSync('git', ['show', `${PINNED_CFP_BASE_SHA}:${file}`], { cwd: root, encoding: 'utf8' });
  const files = loadWorkspaceFiles(root);
  const after = files.find(entry => entry.name === file).source;
  const evaluate = (oldSource, newSource) => evaluateSources(oldSource, [{ name: file, source: newSource }]);
  assert.equal(evaluate(before, after).status, 'ok');
  for (const [from, to] of [
    ['"cfpOpen" in patch || "cfpCloseDate" in patch', '"cfpOpen" in patch'],
    ['revalidatePath(`/organizer/events/${updated.slug}/settings`)', 'revalidatePath("/", "layout")'],
    ['revalidatePath(path)', 'revalidatePath(`/events/${updated.slug}`)'],
    ['name: (v) => str(v)', 'name: (v) => str(v).trim()'],
    ['export async function updateEvent', 'async function updateEvent'],
  ]) {
    const mutated = after.replace(from, to);
    assert.notEqual(mutated, after, from);
    assert.equal(evaluate(before, mutated).status, 'mismatch', from);
  }
  const changedBefore = before.replace('name: (v) => str(v)', 'name: (v) => str(v).trim()');
  assert.notEqual(changedBefore, before);
  assert.equal(evaluate(changedBefore, after).status, 'mismatch');
});

test("the track allowance is exactly four literal entries and two additive exports", () => {
  assert.deepEqual(APPROVED_TRACK_ENTRIES, {
    TRACK_MARKETING_DESCRIPTION_MAX: "src/lib/track-management.ts",
    readTrackPresentation: "src/lib/track-management.ts",
    createTrack: "src/lib/mcp-tools/handlers/tracks.ts",
    MCP_TRACK_WRITE_TOOLS: "src/lib/mcp-tools/handlers/tracks.ts",
  });
  assert.deepEqual(APPROVED_TRACK_EXPORTS, ["createTrack", "MCP_TRACK_WRITE_TOOLS"]);
  assertFrozenLiveExports(loadWorkspaceFiles(root));
});

test("an arbitrary fifth declaration and every allowance prefix-neighbor fail", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, "ok");
  for (const name of ["arbitraryFifth", "TRACK_MARKETING_DESCRIPTION_MAX_extra", "readTrackPresentationExtra", "createTrackExtra", "MCP_TRACK_WRITE_TOOLS_EXTRA", "normalizeTrackName", "readCreateTrack", "UPDATE_TRACK_KEYS_EXTRA", "TrackPatchExtra", "readTrackPatchExtra", "updateTrackExtra"]) {
    for (const target of ["src/lib/mcp-tools/handlers/tracks.ts", "src/lib/track-management.ts"]) {
      const mutated = files.map((file) => file.name === target
        ? { ...file, source: `${file.source}\nfunction ${name}() {}\n` } : file);
      const result = evaluateSources(base, mutated);
      assert.equal(result.status, "mismatch", `${target}: ${name}`);
      assert.ok(result.problems.includes(`mismatch: ${name} is new`));
    }
  }
});

test("a fifth barrel export fails even when it resolves to a pinned declaration", () => {
  const files = loadWorkspaceFiles(root);
  assertFrozenLiveExports(files);
  const mutated = files.map((file) => {
    if (file.name === BARREL_PATH) return { ...file, source: `${file.source}\nexport { readTrackPatch } from "./handlers/tracks";\n` };
    if (file.name === "src/lib/mcp-tools/handlers/tracks.ts") return { ...file, source: `${file.source}\nexport { readTrackPatch };\n` };
    return file;
  });
  assert.equal(assertBarrelExportsResolve(mutated).ok, true);
  assert.throws(() => assertFrozenLiveExports(mutated), assert.AssertionError);
});

test("unapproved external re-exports and shared prefix-neighbors cannot resolve", () => {
  const files = loadWorkspaceFiles(root);
  assertFrozenLiveExports(files);
  for (const [before, after] of [
    ['export { TRACK_MARKETING_DESCRIPTION_MAX } from "../../track-management";', 'export { TRACK_MARKETING_DESCRIPTION_MAX } from "../../unapproved-track-management";'],
    ['export { TRACK_MARKETING_DESCRIPTION_MAX } from "../../track-management";', 'export { TRACK_MARKETING_DESCRIPTION_MAX } from "unapproved-package";'],
  ]) {
    const mutated = files.map((file) => file.name === "src/lib/mcp-tools/handlers/tracks.ts"
      ? { ...file, source: file.source.replace(before, after) } : file);
    assert.notDeepEqual(mutated, files);
    const result = assertBarrelExportsResolve(mutated);
    assert.equal(result.ok, false);
    assert.match(result.error, /cannot resolve/);
  }
  for (const name of ["readTrackPresentationExtra", "normalizeTrackName", "readCreateTrack", "UPDATE_TRACK_KEYS_EXTRA", "TrackPatchExtra", "readTrackPatchExtra", "updateTrackExtra"]) {
    const mutated = files.map((file) => file.name === BARREL_PATH
      ? { ...file, source: `${file.source}\nexport { ${name} } from "../track-management";\n` } : file);
    const result = assertBarrelExportsResolve(mutated);
    assert.equal(result.ok, false);
    assert.match(result.error, /does not export/);
  }
});

test("removing any of the 44 pinned declarations still fails after the track allowance", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, "ok");
  for (const { name } of parseTopLevel(BARREL_PATH, base).declarations) {
    const target = files.find((file) => parseTopLevel(file.name, file.source).declarations.some((decl) => decl.name === name));
    assert.ok(target, name);
    const tree = ts.createSourceFile(target.name, target.source, ts.ScriptTarget.Latest, true);
    const node = tree.statements.find((statement) => {
      const binding = ts.isVariableStatement(statement) ? statement.declarationList.declarations[0].name : statement.name;
      return binding && ts.isIdentifier(binding) && binding.text === name;
    });
    assert.ok(node, name);
    const mutated = files.map((file) => file === target ? {
      ...file, source: file.source.slice(0, node.getFullStart()) + file.source.slice(node.end),
    } : file);
    assert.notEqual(evaluateSources(base, mutated).status, "ok", name);
  }
});

test("edits to the extracted pinned validator, wrapper, and bounds still fail", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, "ok");
  for (const [target, before, after] of [
    ["src/lib/track-management.ts", "= 600", "= 601"],
    ["src/lib/track-management.ts", "= 999", "= 998"],
    ["src/lib/track-management.ts", ' = "utf16"', ' = "codePoints"'],
    ["src/lib/track-management.ts", "value < 0", "value < 1"],
    ["src/lib/mcp-tools/handlers/tracks.ts", "readTrackPresentation(params)", 'readTrackPresentation(params, "codePoints")'],
    ["src/lib/mcp-tools/handlers/tracks.ts", "Object.keys(patch).length === 0", "Object.keys(patch).length === 1"],
  ]) {
    const mutated = files.map((file) => file.name === target
      ? { ...file, source: file.source.replace(before, after) } : file);
    assert.notDeepEqual(mutated, files, before);
    assert.equal(evaluateSources(base, mutated).status, "mismatch", before);
  }
});

test("the five exact #105 declaration edits reject stale bases and further body or export changes", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, "ok");
  const tracks = files.find((file) => file.name === "src/lib/mcp-tools/handlers/tracks.ts");
  const declaration = (source, name) => {
    const tree = ts.createSourceFile(tracks.name, source, ts.ScriptTarget.Latest, true);
    const node = tree.statements.find((statement) => {
      const binding = ts.isVariableStatement(statement) ? statement.declarationList.declarations[0].name : statement.name;
      return binding && ts.isIdentifier(binding) && binding.text === name;
    });
    assert.ok(node, name);
    return declarationSourceText(tree, node).trim();
  };
  for (const [name, from, to] of [
    ["revalidateTrackPages", '"layout"', '"page"'],
    ["UPDATE_TRACK_KEYS", '"name"', '"rename"'],
    ["TrackPatch", "name?: string", "name?: number"],
    ["readTrackPatch", "readTrackName(params.name)", "String(params.name)"],
    ["updateTrack", "if (result.changed)", "if (!result.changed)"],
  ]) {
    const oldDeclaration = declaration(base, name);
    const newDeclaration = declaration(tracks.source, name);
    const evaluate = (oldSource, newSource) => evaluateSources(oldSource, [{ name: tracks.name, source: newSource }]);
    assert.equal(evaluate(oldDeclaration, newDeclaration).status, "ok", name);
    assert.equal(evaluate(`${oldDeclaration}\n`, newDeclaration).status, "ok", name);
    const unchanged = "const unchanged = 1;";
    assert.equal(evaluate(unchanged, `${unchanged}\n${newDeclaration}`).status, "mismatch", `${name}: missing before declaration`);
    assert.equal(evaluate(`${unchanged}\n${oldDeclaration}`, unchanged).status, "mismatch", `${name}: missing after declaration`);
    const changed = newDeclaration.replace(from, to);
    assert.notEqual(changed, newDeclaration, name);
    assert.equal(evaluate(oldDeclaration, changed).status, "mismatch", `${name}: further edit`);
    const exportChange = (source) => source.includes("export async function")
      ? source.replace("export async function", "async function") : `export ${source}`;
    assert.equal(evaluate(exportChange(oldDeclaration), newDeclaration).status, "mismatch", `${name}: stale base`);
    assert.equal(evaluate(oldDeclaration, exportChange(newDeclaration)).status, "mismatch", `${name}: changed export`);
    const neighbor = newDeclaration.replaceAll(name, `${name}Extra`);
    assert.equal(evaluate(oldDeclaration, neighbor).status, "mismatch", `${name}: prefix neighbor`);
  }
});

test("track rename allowances admit no other declaration kind or barrel export", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, "ok");
  const names = ["unapprovedRename", "UPDATE_TRACK_KEYS_EXTRA", "TrackPatchExtra", "readTrackPatchExtra", "updateTrackExtra"];
  for (const name of names) {
    for (const declaration of [
      `function ${name}() {}`, `const ${name} = 1;`, `let ${name} = 1;`, `var ${name} = 1;`,
      `type ${name} = string;`, `interface ${name} {}`, `class ${name} {}`, `enum ${name} { Value }`,
    ]) {
      for (const prefix of ["", "export "]) {
        const mutated = files.map((file) => file.name === "src/lib/mcp-tools/handlers/tracks.ts"
          ? { ...file, source: `${file.source}\n${prefix}${declaration}\n` } : file);
        const result = evaluateSources(base, mutated);
        assert.equal(result.status, "mismatch", `${prefix}${declaration}`);
        assert.ok(result.problems.includes(`mismatch: ${name} is new`));
      }
    }
    const exported = files.map((file) => {
      if (file.name === BARREL_PATH) return { ...file, source: `${file.source}\nexport { ${name} } from "./handlers/tracks";\n` };
      if (file.name === "src/lib/mcp-tools/handlers/tracks.ts") return { ...file, source: `${file.source}\nexport function ${name}() {}\n` };
      return file;
    });
    assert.equal(assertBarrelExportsResolve(exported).ok, true);
    assert.throws(() => assertFrozenLiveExports(exported), assert.AssertionError, name);
  }
});

test("the exact #483 CFP decision adapter allowance rejects scope, actor, notify, stale-base, and neighboring edits", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  const cfp = files.find(file => file.name === "src/lib/mcp-tools/handlers/cfp.ts");
  const declaration = source => {
    const tree = ts.createSourceFile(cfp.name, source, ts.ScriptTarget.Latest, true);
    const node = tree.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "setCfpStatus");
    assert.ok(node);
    return declarationSourceText(tree, node).trim();
  };
  const before = declaration(base);
  const after = declaration(cfp.source);
  const evaluate = (oldText, newText) => evaluateSources(oldText, [{ name: cfp.name, source: newText }]).status;
  assert.equal(evaluate(before, after), "ok");
  for (const [from, to] of [
    ["!eventInScope(ctx, existing.eventId)", "false"],
    ["mcpAuditActor(ctx)", "mcpAuditActor({ ...ctx, keyId: 'wrong' })"],
    ["params.notify !== false", "true"],
    ["decideCfpSubmission({", "otherCommand({"],
    ["emailError: email.error", "emailError: existing.email"],
  ]) {
    const changed = after.replace(from, to);
    assert.notEqual(changed, after);
    assert.equal(evaluate(before, changed), "mismatch", from);
  }
  assert.equal(evaluate(before.replace("const notify", "const oldNotify"), after), "mismatch");
  assert.equal(evaluate(before, after.replace("export async function", "async function")), "mismatch");
  assert.equal(evaluate(before, after.replaceAll("setCfpStatus", "setCfpStatusExtra")), "mismatch");
  assert.equal(evaluate(before, `${after}\nconst unapproved = true;`), "mismatch");
  assert.equal(evaluateSources(base, files.map(file => file.name === cfp.name
    ? { ...file, source: file.source.replace("return prisma.cfpSubmission.findMany", "return otherClient.cfpSubmission.findMany") }
    : file)).status, "mismatch");
});


test("the exact #224 invalidator change rejects false success, lost failure, path and rename drift", (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, "ok");
  for (const [before, after] of [
    ["return true;", "return false;"],
    ["return false;", "return true;"],
    ['revalidatePath("/")', 'revalidatePath("/other")'],
    ['"layout"', '"page"'],
    ["`/events/${slug}`", "`/other/${slug}`"],
    ["renamed = false", "renamed = true"],
  ]) {
    const mutated = files.map(file => file.name === "src/lib/mcp-tools/handlers/tracks.ts"
      ? { ...file, source: file.source.replace(before, after) } : file);
    assert.notDeepEqual(mutated, files, before);
    assert.equal(evaluateSources(base, mutated).status, "mismatch", before);
  }
});

test("the exact #726 legacy CTA context allowance rejects untrusted context, scope, concurrency and neighboring drift", () => {
  const name = "src/lib/mcp-tools/handlers/page-config.ts";
  const declaration = source => {
    const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
    const node = tree.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "updateEventPageConfigTool");
    assert.ok(node);
    return declarationSourceText(tree, node).trim();
  };
  const before = declaration(gitRunner(["show", `origin/main:${name}`]).stdout)
    .replace("normalizeEventPageConfigFields(merged, existing?.heroCtaHref)", "normalizeEventPageConfigFields(merged)");
  const after = declaration(loadWorkspaceFiles(root).find(file => file.name === name).source);
  const evaluate = (oldText, newText) => evaluateSources(oldText, [{ name, source: newText }]).status;
  assert.equal(evaluate(before, after), "ok");
  for (const [from, to] of [
    ["merged, existing?.heroCtaHref", "merged, params.heroCtaHref"],
    ["where: { id: evId }", "where: { id: ctx.eventId }"],
    ["    expectedUpdatedAt,", "    expectedUpdatedAt: null,"],
    ["await audit(", "void audit("],
    ["export async function", "async function"],
    ["updateEventPageConfigTool", "updateEventPageConfigToolExtra"],
  ]) {
    const changed = after.replace(from, to);
    assert.notEqual(changed, after, from);
    assert.equal(evaluate(before, changed), "mismatch", from);
  }
  assert.equal(evaluate(before.replace("const merged", "const staleMerged"), after), "mismatch");
  assert.equal(evaluate(before, `${after}\nconst unapproved = true;`), "mismatch");
});

test('the exact #726 patch forwarding rejects flags, empty patches, scope changes and stale bases', (t) => {
  if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: root })) return;
  const base = readPinnedBase(PINNED_BASE_SHA, gitRunner);
  const files = loadWorkspaceFiles(root);
  assert.equal(evaluateSources(base, files).status, 'ok');
  for (const [file, legacy] of [
    ['speakers', 'true'], ['sessions', 'Object.keys(patch).some((key) => key in SPEAKER_FIELDS)'],
  ]) {
    const target = `${MODULE_DIR}/${file}.ts`;
    for (const [before, after] of [
      ['    patch,\n    (tx', '    false,\n    (tx'],
      ['    patch,\n    (tx', '    Boolean(patch),\n    (tx'],
      ['    patch,\n    (tx', '    {},\n    (tx'],
      ['!eventInScope(ctx, existing.eventId)', 'false'],
      ['await audit(ctx,', 'void audit(ctx,'],
    ]) {
      const mutated = files.map((entry) => entry.name === target ? { ...entry, source: entry.source.replace(before, after) } : entry);
      assert.notDeepEqual(mutated, files);
      assert.equal(evaluateSources(base, mutated).status, 'mismatch');
    }
    // The guard still accepts its exact historical declaration; the typed service rejects that boolean API.
    const historical = files.map((entry) => entry.name === target ? {
      ...entry, source: entry.source.replace('    patch,\n    (tx', `    ${legacy},\n    (tx`),
    } : entry);
    assert.equal(evaluateSources(base, historical).status, 'ok');
    const stale = base.replace(`    ${legacy},\n    (tx`, '    {},\n    (tx');
    assert.notEqual(stale, base);
    assert.equal(evaluateSources(stale, files).status, 'mismatch');
  }
});

test('the #726 shared speaker field contract rejects table drift and handler-to-core cycles', () => {
  const name = `${MODULE_DIR}/speakers.ts`;
  const declaration = (source) => JSON.parse(parseTopLevel(name, source).declarations.find((d) => d.name === 'SPEAKER_FIELDS').text).code;
  const before = declaration(gitRunner(['show', `origin/main:${name}`]).stdout);
  const after = declaration(readFileSync(name, 'utf8'));
  const evaluate = (source) => evaluateSources(before, [{ name, source }]).status;
  assert.equal(evaluate(after), 'ok');
  for (const [from, to] of [['speakerTitle', 'speakerFuture'], ['Record<SpeakerField', 'Record<string'], ['str(v)', 'String(v)']]) {
    const changed = after.replace(from, to);
    assert.notEqual(changed, after);
    assert.equal(evaluate(changed), 'mismatch');
  }
  const core = readFileSync('src/lib/session-speakers.ts', 'utf8');
  const tree = ts.createSourceFile('core.ts', core, ts.ScriptTarget.Latest, true);
  assert.ok(tree.statements.filter(ts.isImportDeclaration).every((node) => !node.moduleSpecifier.text.includes('mcp')));
  assert.ok(readFileSync(name, 'utf8').includes('import type { SpeakerField } from "../../session-speakers"'));
});
