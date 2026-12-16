/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { requirePinnedCommits } from "./lib/pinned-history.mjs";

import {
  BARREL_FILE,
  LINE_CAP,
  collectImportEdges,
  compareDeclarations,
  findImportCycle,
  formatReport,
  loadAfterFiles,
  moduleLineCount,
  parseTopLevel,
  pinnedShaFromArgv,
  readBeforeFromGit,
  rejectUnparsed,
  resolveInstallUpdateSpecifier,
} from "./check-install-updates-split.mjs";

const FOO = "export function foo(): number {\n  return 1;\n}\n";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The commit this split (#385) was cut from. Written as a literal. The check
// reads that blob and does not discover a base commit from the branch graph.
const SPLIT_BASE_SHA = "c0bb334addb01272f5a2cf6b48731c9d8080822a";

function compare(before, afterText, name = "after.ts") {
  return compareDeclarations(before, [{ name, text: afterText }]);
}

function tempRepo(barrelText = "export const A = 1;\n") {
  const repo = mkdtempSync(path.join(tmpdir(), "install-updates-split-"));
  const lib = path.join(repo, "src/lib");
  mkdirSync(lib, { recursive: true });
  writeFileSync(path.join(lib, "install-updates.ts"), barrelText);
  return repo;
}

test("identical declaration text matches", () => {
  const result = compare(FOO, FOO);
  assert.equal(result.ok, true);
  assert.equal(result.declarationCount, 1);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.changed, []);
});

test("a one-character body change names the declaration and does not pass", () => {
  const result = compare(FOO, FOO.replace("return 1", "return 2"));
  assert.equal(result.ok, false);
  assert.equal(result.changed.length, 1);
  assert.equal(result.changed[0].name, "foo");
  assert.match(result.changed[0].detail, /return 2/);
  assert.match(formatReport(result, SPLIT_BASE_SHA), /mismatch: foo/);
  assert.doesNotMatch(formatReport(result, SPLIT_BASE_SHA), /^ok$/m);
});

test("trailing whitespace and CRLF do not count as a change", () => {
  const before = "export function foo(): number {\r\n  return 1;  \r\n}\r\n";
  const after = "export function foo(): number {\n  return 1;\n}\n";
  assert.equal(compare(before, after).ok, true);
});

test("reindentation is a change", () => {
  const result = compare(FOO, FOO.replace("  return 1;", "    return 1;"));
  assert.equal(result.ok, false);
  assert.equal(result.changed[0].name, "foo");
});

test("adding an export keyword to the declaration is a change", () => {
  const before = "function foo(): number {\n  return 1;\n}\n";
  const after = "export function foo(): number {\n  return 1;\n}\n";
  const result = compare(before, after);
  assert.equal(result.ok, false);
  assert.equal(result.changed[0].name, "foo");
});

test("a missing declaration, an extra declaration, and a duplicate are mismatches", () => {
  const missing = compareDeclarations(FOO, [
    { name: "after.ts", text: "export function other(): number {\n  return 1;\n}\n" },
  ]);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ["foo"]);
  assert.deepEqual(missing.extra, ["other"]);

  const extra = compare(FOO, `${FOO}\nexport function extra(): number {\n  return 1;\n}\n`);
  assert.equal(extra.ok, false);
  assert.deepEqual(extra.extra, ["extra"]);

  const duplicated = compareDeclarations(FOO, [
    { name: "a.ts", text: FOO },
    { name: "b.ts", text: FOO },
  ]);
  assert.equal(duplicated.ok, false);
  assert.ok(
    duplicated.changed.some((item) => item.name === "foo" && /more than once/.test(item.detail)),
  );
});

test("a local export list of an existing declaration is a bridge, not a new declaration", () => {
  const before = "function foo(): number {\n  return 1;\n}\n";
  const after = `${before}\nexport { foo };\n`;
  const result = compare(before, after);
  assert.equal(result.ok, true, formatReport(result, "fixture"));
  assert.ok(result.bridges.some((bridge) => bridge.endsWith(":foo")));
});

test("a local export list of an undeclared name fails", () => {
  const result = compare(FOO, `${FOO}\nexport { missing };\n`);
  assert.equal(result.ok, false);
  assert.ok(result.bridgeErrors.some((error) => error.includes("missing")));
});

test("a bridge of a name the base file never declared fails", () => {
  const result = compareDeclarations(FOO, [
    { name: "a.ts", text: `${FOO}\nfunction extra(): number {\n  return 1;\n}\nexport { extra };\n` },
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.bridgeErrors.some((error) => error.includes("extra")));
});

test("a renamed export fails closed", () => {
  assert.throws(() => compare(FOO, `${FOO}\nexport { foo as bar };\n`), /renamed export/);
});

test("a new import and a re-export are allowed", () => {
  const afterA = `import { something } from "node:os";\n${FOO}`;
  const afterB = 'export { foo } from "./a";\n';
  const result = compareDeclarations(FOO, [
    { name: "a.ts", text: afterA },
    { name: "b.ts", text: afterB },
  ]);
  assert.equal(result.ok, true, formatReport(result, "fixture"));
});

test("export * fails closed", () => {
  assert.throws(() => compare(FOO, `${FOO}\nexport * from "./other";\n`), /export \*/);
});

test("a top-level expression fails closed", () => {
  assert.throws(() => compare(FOO, `${FOO}\nconsole.log("side effect");\n`), /unexpected top-level/);
});

test("a syntax error fails closed instead of matching", () => {
  assert.throws(() => compare(FOO, "export function foo( {\n"), /cannot parse/);
});

test("a missing diagnostic list fails closed instead of matching", () => {
  assert.throws(
    () => rejectUnparsed({ parseDiagnostics: undefined }, "x.ts"),
    /did not report diagnostics/,
  );
  assert.throws(() => rejectUnparsed({}, "x.ts"), /did not report diagnostics/);
  assert.throws(
    () => rejectUnparsed({ parseDiagnostics: [{ messageText: "bad token" }] }, "x.ts"),
    /cannot parse/,
  );
});

test("an empty source, an empty before, and no after files cannot match", () => {
  assert.throws(() => parseTopLevel("", "x.ts"), /empty source/);
  assert.throws(() => compare("", FOO), /empty source/);
  assert.throws(() => compareDeclarations(FOO, []), /no after files/);
  assert.throws(() => compare("import { x } from './x';\n", FOO), /no top-level declarations/);
});

test("a multi-declarator and a binding pattern fail closed", () => {
  assert.throws(() => parseTopLevel("const a = 1, b = 2;\n", "x.ts"), /multi-declarator/);
  assert.throws(() => parseTopLevel("const { a } = { a: 1 };\n", "x.ts"), /binding-pattern/);
});

test("an attached doc comment is part of the declaration", () => {
  const before = "/** kept */\nexport function foo(): number {\n  return 1;\n}\n";
  const dropped = "export function foo(): number {\n  return 1;\n}\n";
  const result = compare(before, dropped);
  assert.equal(result.ok, false);
  assert.equal(result.changed[0].name, "foo");
});

test("git failure is not treated as an empty before file", () => {
  const runner = () => ({
    code: 1,
    stdout: FOO,
    stderr: "blob missing",
    error: "",
  });
  assert.throws(() => readBeforeFromGit("/tmp/does-not-matter", SPLIT_BASE_SHA, runner), /blob missing/);
});

test("a missing or short sha does not run git", () => {
  let calls = 0;
  const runner = () => {
    calls += 1;
    return { code: 0, stdout: FOO, stderr: "", error: "" };
  };
  assert.throws(() => readBeforeFromGit("/tmp/repo", undefined, runner), /40 hex/);
  assert.throws(() => readBeforeFromGit("/tmp/repo", "abc", runner), /40 hex/);
  assert.throws(() => readBeforeFromGit("/tmp/repo", `${"a".repeat(40)}\n`, runner), /40 hex/);
  assert.equal(calls, 0);
});

test("empty git show output fails", () => {
  const runner = () => ({ code: 0, stdout: "", stderr: "", error: "" });
  assert.throws(() => readBeforeFromGit("/tmp/repo", SPLIT_BASE_SHA, runner), /empty text/);
});

test("argv without a pinned sha fails closed", () => {
  assert.throws(() => pinnedShaFromArgv(["node", "script"]), /required/);
  assert.throws(() => pinnedShaFromArgv(["node", "script", "--base"]), /40 hex/);
  assert.throws(() => pinnedShaFromArgv(["node", "script", "--base", "HEAD"]), /40 hex/);
  assert.equal(pinnedShaFromArgv(["node", "script", "--base", SPLIT_BASE_SHA]), SPLIT_BASE_SHA);
});

test("the checker source does not discover a base commit", () => {
  const source = readFileSync(
    new URL("./check-install-updates-split.mjs", import.meta.url),
    "utf8",
  );
  assert.equal(source.includes("merge-base"), false);
});

test("loadAfterFiles fails closed on a missing barrel, index.ts, and unexpected files", () => {
  const repo = tempRepo();
  const barrel = path.join(repo, "src/lib/install-updates.ts");
  writeFileSync(barrel, "");
  assert.throws(() => loadAfterFiles(repo), /empty/);

  writeFileSync(barrel, "export const A = 1;\n");
  const dir = path.join(repo, "src/lib/install-updates");
  mkdirSync(dir);
  assert.throws(() => loadAfterFiles(repo), /no modules/);

  writeFileSync(path.join(dir, "notes.txt"), "hello\n");
  assert.throws(() => loadAfterFiles(repo), /unexpected file notes.txt/);

  const nested = tempRepo();
  const nestedDir = path.join(nested, "src/lib/install-updates");
  mkdirSync(path.join(nestedDir, "child"), { recursive: true });
  assert.throws(() => loadAfterFiles(nested), /subdirectory/);

  const indexed = tempRepo();
  const indexedDir = path.join(indexed, "src/lib/install-updates");
  mkdirSync(indexedDir);
  writeFileSync(path.join(indexedDir, "index.ts"), "export const A = 1;\n");
  assert.throws(() => loadAfterFiles(indexed), /index\.ts competes/);
});

test("a directory that does not exist leaves the barrel as the only after file", () => {
  const repo = tempRepo("export const A = 1;\n");
  const files = loadAfterFiles(repo);
  assert.deepEqual(
    files.map((file) => file.name),
    [BARREL_FILE],
  );
});

test("line cap counts a last line with no trailing newline and rejects empty text", () => {
  assert.equal(moduleLineCount("a\nb\nc", "m.ts"), 3);
  assert.equal(moduleLineCount("a\nb\nc\n", "m.ts"), 3);
  assert.equal(moduleLineCount(`${"x\n".repeat(LINE_CAP)}`, "m.ts"), LINE_CAP);
  assert.equal(moduleLineCount(`${"x\n".repeat(LINE_CAP)}y`, "m.ts"), LINE_CAP + 1);
  assert.throws(() => moduleLineCount("", "m.ts"), /empty/);
});

test("import cycles are reported and external imports are not edges", () => {
  const acyclic = findImportCycle([
    ["src/lib/install-updates.ts", "src/lib/install-updates/types.ts"],
    ["src/lib/install-updates/status.ts", "src/lib/install-updates/types.ts"],
  ]);
  assert.equal(acyclic, null);

  const direct = findImportCycle([
    ["a.ts", "b.ts"],
    ["b.ts", "a.ts"],
  ]);
  assert.deepEqual(direct, ["a.ts", "b.ts", "a.ts"]);

  const longer = findImportCycle([
    ["a.ts", "b.ts"],
    ["b.ts", "c.ts"],
    ["c.ts", "a.ts"],
  ]);
  assert.deepEqual(longer, ["a.ts", "b.ts", "c.ts", "a.ts"]);

  const self = findImportCycle([["a.ts", "a.ts"]]);
  assert.deepEqual(self, ["a.ts", "a.ts"]);
});

test("a non-literal import and export * cannot evaluate the graph", () => {
  const dynamic = 'export const a = 1;\nexport const load = () => import(name);\n';
  assert.throws(() => collectImportEdges([{ id: "a.ts", text: dynamic }]), /non-literal import\(\)/);
  const star = 'export * from "./other";\n';
  assert.throws(() => collectImportEdges([{ id: BARREL_FILE, text: star }]), /export \*/);
});

test("sibling specifiers become edges and an ambiguous specifier fails closed", () => {
  assert.equal(
    resolveInstallUpdateSpecifier(BARREL_FILE, "./install-updates/constants"),
    "src/lib/install-updates/constants.ts",
  );
  assert.equal(
    resolveInstallUpdateSpecifier("src/lib/install-updates/status.ts", "./types"),
    "src/lib/install-updates/types.ts",
  );
  assert.equal(
    resolveInstallUpdateSpecifier("src/lib/install-updates/status.ts", "@/lib/install-updates"),
    BARREL_FILE,
  );
  assert.equal(
    resolveInstallUpdateSpecifier("src/lib/install-updates/status.ts", "@/lib/status"),
    null,
  );
  assert.throws(
    () => resolveInstallUpdateSpecifier(BARREL_FILE, "./install-updates"),
    /ambiguous/,
  );
  assert.throws(
    () =>
      resolveInstallUpdateSpecifier(
        "src/lib/install-updates/status.ts",
        "../install-updates",
      ),
    /ambiguous/,
  );
  assert.equal(
    resolveInstallUpdateSpecifier(
      "src/lib/install-updates/status.ts",
      "../install-updates.ts",
    ),
    BARREL_FILE,
  );

  const files = [
    {
      id: BARREL_FILE,
      text: 'export { A } from "./install-updates/constants";\n',
    },
    {
      id: "src/lib/install-updates/constants.ts",
      text: 'import { createLogger } from "@/lib/logger";\nexport const A = 1;\n',
    },
  ];
  assert.deepEqual(collectImportEdges(files), [
    [BARREL_FILE, "src/lib/install-updates/constants.ts"],
  ]);

  const cycleFiles = [
    {
      id: BARREL_FILE,
      text: 'export { a } from "./install-updates/status";\n',
    },
    {
      id: "src/lib/install-updates/status.ts",
      text: 'import { a } from "@/lib/install-updates";\nexport const a = 1;\n',
    },
  ];
  const cycle = findImportCycle(collectImportEdges(cycleFiles));
  assert.ok(cycle);
  assert.equal(cycle[0], cycle[cycle.length - 1]);
});

test("an import of a module that is not in the set fails closed", () => {
  const files = [
    {
      id: "src/lib/install-updates/status.ts",
      text: 'import { A } from "./missing";\nexport const b = 1;\n',
    },
  ];
  assert.throws(() => collectImportEdges(files), /not in the module set/);
});

test("the lane tree matches the pinned base file", (t) => {
  if (!requirePinnedCommits(t, [SPLIT_BASE_SHA], { cwd: root })) return;
  const result = spawnSync(
    process.execPath,
    ["scripts/check-install-updates-split.mjs", "--base", SPLIT_BASE_SHA],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /^base-declarations: (\d+)$/m);
  const count = Number(/^base-declarations: (\d+)$/m.exec(result.stdout)?.[1]);
  assert.ok(count > 0);
  assert.match(result.stdout, /^ok$/m);
  const names = result.stdout
    .split("\n")
    .filter((line) => line && line !== "ok" && !line.startsWith("base-declarations:") && !line.startsWith("base:"));
  assert.equal(names.length, count);
  assert.equal(new Set(names).size, count);

  const exportTest = readFileSync(
    path.join(root, "tests/unit/install-updates-exports.test.ts"),
    "utf8",
  );
  assert.ok(exportTest.includes(SPLIT_BASE_SHA));
});

// Frozen after the split. Order is the barrel, then module files sorted by
// path, which is what loadAfterFiles returns. A different set fails closed
// instead of being treated as "still the split".
const EXPECTED_SPLIT_FILES = [
  BARREL_FILE,
  "src/lib/install-updates/audit.ts",
  "src/lib/install-updates/constants.ts",
  "src/lib/install-updates/format.ts",
  "src/lib/install-updates/gates.ts",
  "src/lib/install-updates/github-port.ts",
  "src/lib/install-updates/install-target.ts",
  "src/lib/install-updates/lock.ts",
  "src/lib/install-updates/promote-outcome.ts",
  "src/lib/install-updates/promote.ts",
  "src/lib/install-updates/status.ts",
  "src/lib/install-updates/types.ts",
  "src/lib/install-updates/vercel-port.ts",
];

// Import statements in the finished split. Zero would mean the cycle check
// never saw the graph, so a count of zero fails instead of counting as acyclic.
const EXPECTED_IMPORT_EDGES = 47;

test("the split layout stays within the line cap and has no import cycle", () => {
  const files = loadAfterFiles(root);
  const names = files.map((file) => file.name);
  assert.deepEqual(names, EXPECTED_SPLIT_FILES);

  for (const file of files) {
    const lines = moduleLineCount(file.text, file.name);
    assert.ok(
      lines <= LINE_CAP,
      `${file.name} has ${lines} lines, over the ${LINE_CAP} cap`,
    );
  }

  const barrel = files[0];
  const parsed = parseTopLevel(barrel.text, barrel.name);
  assert.equal(parsed.declarations.length, 0, "barrel still holds declarations");
  assert.deepEqual(parsed.bridges, []);
  assert.deepEqual(parsed.bridgeErrors, []);

  const edges = collectImportEdges(files.map((file) => ({ id: file.name, text: file.text })));
  if (edges.length === 0) {
    throw new Error("import graph has no edges; cannot evaluate whether the split is acyclic");
  }
  // Cycle before the edge count. An added back-edge must fail as a cycle
  // even though it also changes the count.
  const cycle = findImportCycle(edges);
  assert.equal(cycle, null, `import cycle: ${(cycle ?? []).join(" -> ")}`);
  assert.equal(edges.length, EXPECTED_IMPORT_EDGES);
  const moduleNames = names.filter((name) => name !== BARREL_FILE);
  const barrelTargets = [
    ...new Set(edges.filter(([from]) => from === BARREL_FILE).map(([, to]) => to)),
  ].sort();
  assert.deepEqual(barrelTargets, moduleNames);
  assert.deepEqual(
    edges.filter(([from, to]) => from === to),
    [],
  );
});

test("the checker exits 2 when the pinned sha is omitted", () => {
  const result = spawnSync(process.execPath, ["scripts/check-install-updates-split.mjs"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT EVALUATE/);
  assert.doesNotMatch(`${result.stdout}`, /^ok$/m);
});

test("publicSurface re-derives the monolith and rejects unaccounted local exports", async () => {
  const { publicSurface } = await import("./check-install-updates-split.mjs");
  assert.deepEqual(publicSurface("export const id = 1;\nexport type Shape = string;\n", "monolith.ts"), { all: ["id", "Shape"], values: ["id"], types: ["Shape"] });
  assert.throws(() => publicSurface("const hidden = 1;\nexport { hidden };\n", "monolith.ts"), /local export list/);
});
