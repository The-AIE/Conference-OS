/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareDeclarations,
  formatReport,
  publicSurface,
  readAfterDirectory,
  readBeforeFromGit,
} from "./check-data-subject-rights-split.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const FOO = "export function foo(): number {\n  return 1;\n}\n";

function compare(before, afterText, name = "after.ts") {
  return compareDeclarations(before, [{ name, text: afterText }]);
}

test("identical declaration text matches", () => {
  const result = compare(FOO, FOO);
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.changed, []);
});

test("a missing declaration is reported and is not a match", () => {
  const result = compareDeclarations(FOO, [
    { name: "after.ts", text: "export function other(): number {\n  return 1;\n}\n" },
  ]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["foo"]);
  assert.deepEqual(result.extra, ["other"]);
});

test("an extra declaration is reported and is not a match", () => {
  const result = compare(
    FOO,
    `${FOO}\nexport function extra(): number {\n  return 1;\n}\n`,
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.extra, ["extra"]);
  assert.deepEqual(result.missing, []);
});

test("a one-character body change is reported", () => {
  const result = compare(FOO, FOO.replace("return 1", "return 2"));
  assert.equal(result.ok, false);
  assert.equal(result.changed.length, 1);
  assert.equal(result.changed[0].name, "foo");
  assert.match(result.changed[0].detail, /return 2/);
});

test("trailing whitespace and CRLF do not count as a change", () => {
  const before = "export function foo(): number {\r\n  return 1;  \r\n}\r\n";
  const after = "export function foo(): number {\n  return 1;\n}\n";
  const result = compare(before, after);
  assert.equal(result.ok, true, formatReport(result, "fixture"));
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

test("a renamed export fails closed", () => {
  assert.throws(
    () => compare(FOO, `${FOO}\nexport { foo as bar };\n`),
    /renamed export/,
  );
});

test("a new import and a re-export are allowed", () => {
  const before = "export function foo(): number {\n  return 1;\n}\n";
  const afterA = `import { something } from "node:os";\n${before}`;
  const afterB = 'export { foo } from "./a";\n';
  const result = compareDeclarations(before, [
    { name: "a.ts", text: afterA },
    { name: "b.ts", text: afterB },
  ]);
  assert.equal(result.ok, true, formatReport(result, "fixture"));
});

test("export * fails closed", () => {
  assert.throws(
    () => compare(FOO, `${FOO}\nexport * from "./other";\n`),
    /export \*/,
  );
});

test("a top-level expression fails closed", () => {
  assert.throws(
    () => compare(FOO, `${FOO}\nconsole.log("side effect");\n`),
    /unexpected top-level/,
  );
});

test("a syntax error fails closed instead of matching", () => {
  assert.throws(
    () => compare(FOO, "export function foo( {\n"),
    /parse error/,
  );
});

test("a duplicate declaration after the split is not a match", () => {
  const result = compareDeclarations(FOO, [
    { name: "a.ts", text: FOO },
    { name: "b.ts", text: FOO },
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.changed.some((item) => item.name === "foo" && /more than once/.test(item.detail)));
});

test("an attached doc comment is part of the declaration", () => {
  const before = "/** kept */\nexport function foo(): number {\n  return 1;\n}\n";
  const dropped = "export function foo(): number {\n  return 1;\n}\n";
  const result = compare(before, dropped);
  assert.equal(result.ok, false);
  assert.equal(result.changed[0].name, "foo");
});

test("publicSurface separates exported values from types and ignores private helpers", () => {
  const source = [
    "export type Id = string;",
    "export function id(value: Id): Id {",
    "  return value;",
    "}",
    "function hidden(): number {",
    "  return 1;",
    "}",
    "",
  ].join("\n");
  const surface = publicSurface(source, "mod.ts");
  assert.deepEqual(surface.all, ["Id", "id"]);
  assert.deepEqual(surface.types, ["Id"]);
  assert.deepEqual(surface.values, ["id"]);
});

test("git failure is not treated as an empty before file", () => {
  const runner = () => ({
    code: 1,
    stdout: FOO,
    stderr: "merge-base exploded",
    error: "",
  });
  assert.throws(
    () => readBeforeFromGit("/tmp/does-not-matter", runner),
    /merge-base exploded/,
  );
});

test("a short merge-base sha does not proceed to git show", () => {
  let calls = 0;
  const runner = (_repo, args) => {
    calls += 1;
    if (args[0] === "merge-base") {
      return { code: 0, stdout: "abc\n", stderr: "", error: "" };
    }
    return { code: 0, stdout: FOO, stderr: "", error: "" };
  };
  assert.throws(() => readBeforeFromGit("/tmp/repo", runner), /full sha/);
  assert.equal(calls, 1);
});

test("empty git show output fails", () => {
  const runner = (_repo, args) => {
    if (args[0] === "merge-base") {
      return { code: 0, stdout: `${"a".repeat(40)}\n`, stderr: "", error: "" };
    }
    return { code: 0, stdout: "", stderr: "", error: "" };
  };
  assert.throws(() => readBeforeFromGit("/tmp/repo", runner), /empty text/);
});

test("readAfterDirectory fails closed on missing, empty, and unexpected files", () => {
  const root = mkdtempSync(path.join(tmpdir(), "dsr-split-"));
  assert.throws(() => readAfterDirectory(path.join(root, "missing")), /cannot read/);
  const empty = path.join(root, "empty");
  mkdirSync(empty);
  assert.throws(() => readAfterDirectory(empty), /no TypeScript files/);
  const odd = path.join(root, "odd");
  mkdirSync(odd);
  writeFileSync(path.join(odd, "notes.txt"), "hello\n");
  assert.throws(() => readAfterDirectory(odd), /unexpected file notes.txt/);
  const nested = path.join(root, "nested");
  mkdirSync(path.join(nested, "child"), { recursive: true });
  writeFileSync(path.join(nested, "child", "hidden.ts"), FOO);
  assert.throws(() => readAfterDirectory(nested), /subdirectory/);
});

test("an empty before source cannot match", () => {
  assert.throws(() => compare("", FOO), /empty source/);
});

test("no after files cannot match", () => {
  assert.throws(() => compareDeclarations(FOO, []), /no after files/);
});

// The commit the split (#368 / PR #372) was cut from. Pinned: after the split
// merged, a later merge-base no longer has src/lib/data-subject-rights.ts.
// Pass the sha into readBeforeFromGit so this committed test never reads the
// merge-base. A missing blob still fails the test.
const SPLIT_BASE_SHA = "9b00d21f8ccb1622334d1146b2f8059b45c7f120";

test("the data-subject-rights barrel still exports every pre-split name", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const before = readBeforeFromGit(repo, undefined, SPLIT_BASE_SHA);
  if (!before.text.includes("export ")) {
    throw new Error("base file text has no exports; cannot evaluate the historical surface");
  }
  const historical = publicSurface(before.text, "src/lib/data-subject-rights.ts");
  if (historical.all.length === 0) {
    throw new Error("pre-split blob exported nothing; cannot check pre-split export names");
  }
  const indexPath = path.join(repo, "src/lib/data-subject-rights/index.ts");
  const indexText = readFileSync(indexPath, "utf8");
  if (indexText.length === 0) {
    throw new Error("index.ts is empty; cannot evaluate the live barrel");
  }
  const sourceFile = ts.createSourceFile(
    "index.ts",
    indexText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const live = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) {
      live.push(element.name.text);
    }
  }
  if (live.length === 0) {
    throw new Error("live barrel exported nothing; cannot check pre-split export names");
  }
  const missing = historical.all.filter((name) => !live.includes(name));
  assert.deepEqual(missing, [], "the data-subject-rights barrel still exports every pre-split name");
});
