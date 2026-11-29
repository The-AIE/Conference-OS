/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareDeclarations,
  formatReport,
  publicSurface,
  parseTopLevel,
  readAfterDirectory,
  readBeforeFromGit,
} from "./check-data-subject-rights-split.mjs";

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

// Freeze the actual split tree for historical equivalence. The live check
// below protects all declarations against the reviewed keyed-writer baseline.
const SPLIT_AFTER_SHA = "18240aee1d1db5758ef173f10f8324e6ffbf4ce1";
test("the historical split preserves every declaration from its base", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const before = readBeforeFromGit(repo, undefined, SPLIT_BASE_SHA);
  const directory = "src/lib/data-subject-rights";
  const names = execFileSync("git", ["ls-tree", "--name-only", `${SPLIT_AFTER_SHA}:${directory}`], {
    cwd: repo, encoding: "utf8",
  }).trim().split("\n");
  assert.deepEqual(names, ["erase.ts", "export.ts", "index.ts", "subject.ts", "volunteers.ts"]);
  const after = names.map(name => ({ name, text: execFileSync("git", ["show", `${SPLIT_AFTER_SHA}:${directory}/${name}`], {
    cwd: repo, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
  }) }));
  const result = compareDeclarations(before.text, after);
  assert.equal(result.ok, true, formatReport(result, before.sha));
  assert.equal(result.declarationCount > 0, true);
});

test("the pre-keyed writer snapshot preserves the documented split deltas", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const before = readBeforeFromGit(repo, undefined, SPLIT_BASE_SHA);
  // #409 round 2 requires the existing terminal writers to release the new
  // claim. Add only those four exact writes to the expected baseline; every
  // other declaration and statement remains subject to body equivalence.
  const terminalWrite = /(data: \{\n)(\s+)(status: '(?:COMPLETED|FAILED)',)/g;
  assert.equal([...before.text.matchAll(terminalWrite)].length, 4);
  // #426 fix round 11 retains only the total-byte cap for stored DSAR addresses.
  // Keep exact body comparison: only this specific validator delta is allowed.
  const emailReturn = String.raw`  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);`;
  assert.equal(before.text.split(emailReturn).length - 1, 1);
  const expected = before.text.replace(terminalWrite, '$1$2activeErasureKey: null,\n$2$3')
    .replace(emailReturn, "  return Buffer.byteLength(normalized, 'utf8') <= 254 &&\n" + emailReturn.replace('  return ', '    '))
    // The moved first declaration now owns the new file's required header.
    .replace("export function normalizeSubjectEmail", "/**\n * Copyright (c) 2026 Mark R. Hinkle\n * SPDX-License-Identifier: AGPL-3.0-or-later\n */\n\nexport function normalizeSubjectEmail");
  // #489 moves the two email helpers unchanged into email-identity.ts. Include
  // that live file so their bodies remain subject to the same comparison.
  const existing = new Set(["erase.ts", "export.ts", "index.ts", "subject.ts", "volunteers.ts", "email-identity.ts"]);
  // P3 intentionally changes writer behavior. Preserve this historical proof
  // against its reviewed parent instead of exempting changed declarations.
  const previousWriterSha = "f774db46a01c27b3e60c14aebafa3199dea5fcda";
  const after = [...existing].map(name => ({ name, text: execFileSync("git", ["show", `${previousWriterSha}:src/lib/data-subject-rights/${name}`], {
    cwd: repo, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
  }) }))
    .map((file) => {
      if (file.name !== "subject.ts") return file;
      const helpers = parseTopLevel(file.text, file.name).declarations
        .filter((item) => item.name === "runErasureTransaction");
      assert.equal(helpers.length, 1, "only the new transaction helper is exempted");
      const helper = helpers[0];
      return { ...file, text: file.text.slice(0, helper.start) + file.text.slice(helper.end) };
    });
  const result = compareDeclarations(expected, after);
  assert.equal(result.ok, true, formatReport(result, before.sha));
  assert.equal(result.declarationCount > 0, true);
});

test("live split declarations match the reviewed account-claim baseline", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  // #489 P3b intentionally adds account claims to the keyed writers. Pin that change,
  // then compare every live declaration, including the unaffected helpers.
  const writerBaselineSha = "7bac37422b182265e18923a0d9a24b3838b9e43d";
  const existing = new Set(["erase.ts", "export.ts", "index.ts", "subject.ts", "volunteers.ts", "email-identity.ts"]);
  const files = readAfterDirectory(path.join(repo, "src/lib/data-subject-rights"))
    .filter(file => existing.has(file.name));
  assert.equal(files.length, existing.size);
  const contract = (text, name) => {
    const parsed = parseTopLevel(text, name);
    return {
      declarations: parsed.declarations.map(({ name, kind, text, exported }) => ({ name, kind, text, exported })),
      bridges: parsed.bridges,
      bridgeErrors: parsed.bridgeErrors,
    };
  };
  for (const file of files) {
    const before = execFileSync("git", ["show", `${writerBaselineSha}:src/lib/data-subject-rights/${file.name}`], {
      cwd: repo, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    });
    assert.deepEqual(contract(file.text, file.name), contract(before, file.name), file.name);
  }
});
