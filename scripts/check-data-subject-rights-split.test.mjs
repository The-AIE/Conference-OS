/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareDeclarations,
  formatReport,
  parseTopLevel,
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

/**
 * sha256 of parsed declaration text plus re-export text, pinned after #409.
 * Comparing these bodies to the pre-split blob is NOT OK: that blob is the
 * unsalted erasure. A one-character change of a pinned body fails this map.
 */
const DECLARATION_FINGERPRINTS = {
  "alias.ts": "15330e72115fbd675580125c0d352f095e8a4f5deadc2d24eaf25817a49dfbad",
  "coverage-models.ts": "691ad954d91ca621176439a030f3c34cfb217215e657dd8f9c9195f2e4b49a3c",
  "coverage.ts": "f36cde51af279c14a3a4295a6398eadeb3fc4a83574fe8a039c966ffd13b95fe",
  "erase.ts": "e8d0272c8e666f26ccc3e30fef7c8ba5f37f0ba91af3968521aa8430640295f8",
  "export.ts": "15a13b02095a37c1aacbaad28bdd40094c77bac4849e35736ff0629d57e5e323",
  "index.ts": "a84c67317b84df8d67206c736d1ba77af58724ae5a03a04efb4b7023a3ce108d",
  "inventory.ts": "2cf5920b28e6bab0cb5e68265a4404fd646c5baf0f80b6a979d8432bdbb94765",
  "redact.ts": "dc596483f3970450470434a7c29dfdaf57b97464508b46973e266221f36d9849",
  "subject.ts": "60bb37c11e3df1fa5ac02a599c0d5f3eb06a0f148ca9c5804c6165ddfc8e4974",
  "volunteers.ts": "316b2c66e4cd369d29432e97b0fd9bd04a19008ea04285eebc78c0b8926a0a9f",
};

function declarationFingerprint(text, name) {
  const sourceFile = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (!Array.isArray(sourceFile.parseDiagnostics)) {
    throw new Error(`${name} parser reported no diagnostic list; cannot evaluate syntax`);
  }
  if (sourceFile.parseDiagnostics.length > 0) {
    const message = sourceFile.parseDiagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
      .join("; ");
    throw new Error(`cannot parse ${name}: ${message}`);
  }
  const parsed = parseTopLevel(text, name);
  if (!Array.isArray(parsed.declarations) || !Array.isArray(parsed.bridges)) {
    throw new Error(`${name} parser returned no declaration list`);
  }
  const reexports = [];
  ts.forEachChild(sourceFile, (node) => {
    if (ts.isExportDeclaration(node)) reexports.push(node.getText(sourceFile));
  });
  if (parsed.declarations.length + parsed.bridges.length + reexports.length === 0) {
    throw new Error(`${name} declares nothing; cannot evaluate the split`);
  }
  const payload = JSON.stringify({
    declarations: parsed.declarations.map((item) => [item.name, item.kind, item.exported, item.text]),
    bridges: parsed.bridges,
    reexports,
  });
  return createHash("sha256").update(payload).digest("hex");
}

test("the lane tree parses and matches the pinned declaration text", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dir = path.join(repo, "src/lib/data-subject-rights");
  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".ts")).sort();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${dir}: ${message}`);
  }
  if (names.length === 0) {
    throw new Error(`${dir} has no TypeScript files; cannot evaluate the split`);
  }
  let declared = 0;
  for (const name of names) {
    const full = path.join(dir, name);
    const text = readFileSync(full, "utf8");
    if (text.length === 0) throw new Error(`${name} is empty; cannot evaluate the split`);
    const actual = declarationFingerprint(text, name);
    const expected = DECLARATION_FINGERPRINTS[name];
    if (typeof expected !== "string" || expected.length !== 64) {
      throw new Error(`${name} has no pinned declaration fingerprint; refusing to treat an unpinned module as unchanged`);
    }
    assert.equal(actual, expected, `${name} declaration text changed`);
    declared += 1;
  }
  const pinned = Object.keys(DECLARATION_FINGERPRINTS).sort();
  assert.deepEqual(names, pinned, "declaration pin does not match the module directory");
  assert.equal(declared, pinned.length);
  // The pinned base blob must still be readable. Byte-matching the live tree
  // to it was retired: #409 changes declaration bodies. The fixture above
  // still fails a one-character body change, and the fingerprint above fails
  // a one-character change of the live modules.
  const before = readBeforeFromGit(repo, undefined, SPLIT_BASE_SHA);
  if (!before.text.includes("export ")) {
    throw new Error("base file text has no exports; cannot evaluate the historical surface");
  }
});
