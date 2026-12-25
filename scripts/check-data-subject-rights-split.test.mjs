/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

// All historical pins are ancestors of main; live declarations use the
// checked-in pre-keyed snapshot so deleted PR branches are never required.
const SPLIT_AFTER_SHA = "18240aee1d1db5758ef173f10f8324e6ffbf4ce1";
test("the historical split preserves every declaration from its base", (t) => {
  if (isShallow()) return t.skip("historical proof needs full history");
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

test("the pre-keyed writer snapshot preserves the documented split deltas", (t) => {
  if (isShallow()) return t.skip("historical proof needs full history");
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
  // Captured from the pre-keyed implementation, byte-identical to its squash
  // on main (#493). Stored declarations survive deletion of the original branch.
  const after = PRE_KEYED.map(file => ({ name: file.name, text: file.declarations.map(item => item.text).join("\n\n") + (file.bridges.length ? `\nexport { ${file.bridges.join(", ")} };` : "\n// No local export bridges.") }))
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_SOURCE_SHA = "315e20aea01399fdbb86d102e7cc82a0f2dc362a";
const ERASURE_ACTIVATION = JSON.parse(readFileSync(path.join(REPO, "scripts/fixtures/data-subject-erasure-activation.json"), "utf8"));
const PRE_KEYED = JSON.parse(readFileSync(path.join(REPO, "scripts/fixtures/data-subject-pre-keyed.json"), "utf8"));

function isShallow() {
  return execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: REPO, encoding: "utf8" }).trim() === "true";
}

test("every historical SHA pinned by this sensor is an ancestor of the merge target", (t) => {
  if (isShallow()) return t.skip("ancestry proof needs full history");
  // Discover pins from this source so adding another literal cannot evade the check.
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const pins = [...source.matchAll(/"([0-9a-f]{40})"/g)].map(match => match[1]);
  assert.deepEqual(pins, [SPLIT_BASE_SHA, SPLIT_AFTER_SHA, SNAPSHOT_SOURCE_SHA]);
  for (const sha of pins) execFileSync("git", ["merge-base", "--is-ancestor", sha, "origin/main"], { cwd: REPO });
});

test("the pre-keyed fixture matches its main-ancestor source including the transaction helper", (t) => {
  if (isShallow()) return t.skip("snapshot provenance proof needs full history");
  for (const file of PRE_KEYED) {
    const source = execFileSync("git", ["show", `${SNAPSHOT_SOURCE_SHA}:src/lib/data-subject-rights/${file.name}`], { cwd: REPO, encoding: "utf8" });
    const parsed = parseTopLevel(source, file.name);
    assert.deepEqual(parsed.bridges, file.bridges, file.name);
    assert.deepEqual(parsed.declarations.map(({ name, kind, text, exported }) => ({ name, kind, text, exported })), file.declarations, file.name);
  }
});

// Exact replacement digests constrain approved body changes; null means removal.
// Every other declaration must still equal the pre-PR text, including comments.
const INTENDED_DECLARATION_CHANGES = {
  "volunteers.ts:serializeVolunteerAcceptance": null,
  "volunteers.ts:serializeVolunteerGrant": null,
  "volunteers.ts:serializeVolunteerProfile": null,
  // P4 uses concrete Prisma delegates for every catalog adapter.
  "subject.ts:DataSubjectDb": "3d4d7ea5cae2029511616b7dee32e06bfcd211459b767250a87f502a4db0756b",
  // Historical guard still needs this helper; its comment now identifies the active collector.
  "subject.ts:findSubjectRegistrations": "c7a210f7149b3bf3e3e4d98b1f80a6f5191bbfab75e7653337313e9fad10ee2c",
  // Retained reasons reference independently validated codes in the operator result.
  "subject.ts:EraseDataSubjectResult": "9e7060963856a02bc75da974dff244587814da27484938faa5d4d8baa7a30178",
  // P5 resolves the exact entry bridge to the live catalog orchestration body.
  "erase.ts:eraseDataSubject": ERASURE_ACTIVATION.sha256,
  // PR 3 activates projected exports with atomic completion and no history writes.
  "export.ts:exportDataSubject": "30f7b6d23a1d2c4b89f4ea1b9117b351536c3b736c7bd5f7dcc92632e61d1da5",
  "export.ts:DataSubjectExportBundle": "611ea31c18a5ea4d4f55ff5054edde286aee612cb7ca3b125fe91f8a72f534af",
  // CSV now consumes sanitized scalars in export-serialize.ts; answers open in projection.
  "export.ts:filterExportRowsToSubject": "3fb35ae8496f332216e74da5503884848cd4989f5dcc4f3cba4496bbdbdc3208",
  "export.ts:registrationsToCsv": null,
  "export.ts:withOpenedRegistrationAnswers": null,
  // Use the canonical alias module instead of the local unsalted implementation.
  "subject.ts:ERASED_EMAIL_DOMAIN": null,
  // P4 gives each subject transaction a 60-second execution budget.
  "subject.ts:ERASE_DATA_SUBJECT_TX_TIMEOUT_MS": "415a12f1413527b356a0e7959a85f543fb6b097721f8c28b94842850b6073c90",
  // Re-export the keyed alias implementation from alias.ts.
  "subject.ts:anonymizeEmail": null,
  // Re-export the canonical alias recognizer from alias.ts.
  "subject.ts:isAnonymizedEmail": null,
  // Re-export lookup expansion covering keyed and legacy aliases.
  "subject.ts:subjectEmailLookupValues": null,
  // Use the canonical alias module for per-profile suffixes.
  "subject.ts:VOLUNTEER_ALIAS_SUFFIX_LENGTH": null,
  // Use the canonical alias parser for legacy mailboxes.
  "subject.ts:LEGACY_ERASED_ALIAS": null,
  // Use the canonical alias parser for both derived mailbox generations.
  "subject.ts:DERIVED_ERASED_ALIAS": null,
  // Import the canonical keyed subject hash from alias.ts.
  "subject.ts:subjectErasureHash": null,
  // Import the canonical parser covering both alias generations.
  "subject.ts:parseErasedAlias": null,
  // Re-export the keyed per-profile alias implementation.
  "subject.ts:volunteerErasedAlias": null,
  // Track both keyed and legacy subject hashes and derived prefixes.
  "volunteers.ts:VolunteerLookup": "5dd6ef7ce3553392f59f8d9e12c49b9da24e176627deca7f98d113896b02d81d",
  // Expand original mailboxes to both generations and keep alias inputs exact.
  "volunteers.ts:volunteerLookup": "088b8fb14b4f1c8d1febf879340d0af81a0e292a4497d3995e87da1b09b4a0c2",
  // Match derived aliases against either complete subject hash.
  "volunteers.ts:volunteerFieldMatches": "deffaf22098cd55dca158e0b86c4d4e34e292b63f54cda858c6de62f00926c0c",
  // Query exact aliases and derived prefixes for both generations.
  "volunteers.ts:volunteerProfileWhere": "8065c297ec9e3aae99dec2822e71ad54dac349ba3f5ea5bca94aa2391c430afb",
  // Document both canonical alias generations accurately.
  "volunteers.ts:findSubjectVolunteerProfiles": "2aff00a0f3593da70e65a82716851539a6c6b956843a2f9f42f2c30ff1d033b3",
};

const ERASURE_ENTRY = ERASURE_ACTIVATION.entryText;

function assertLiveDeclarations(files) {
  assert.deepEqual(files.map(file => file.name).sort(), PRE_KEYED.map(file => file.name).sort());
  const seen = new Set();
  for (const file of files) {
    if (file.name === "erase.ts") assert.equal(file.entryText, ERASURE_ENTRY, "exact erasure entry bridge");
    const baseline = PRE_KEYED.find(item => item.name === file.name);
    const parsed = parseTopLevel(file.text, file.name);
    // These two former local helpers now come from alias.ts but retain the
    // existing local export bridge; TypeScript validates the imported binding.
    const importedBridges = file.name === "subject.ts" ? ["parseErasedAlias", "subjectErasureHash"] : [];
    assert.deepEqual(parsed.bridgeErrors, importedBridges.map(name => `${file.name} export list names ${name}, which is not declared in that file`), file.name);
    assert.deepEqual(parsed.bridges, baseline.bridges.filter(name => file.name !== 'volunteers.ts' || !["serializeVolunteerProfile","serializeVolunteerGrant","serializeVolunteerAcceptance"].includes(name)), file.name);
    const after = new Map(parsed.declarations.map(item => [item.name, item]));
    for (const before of baseline.declarations) {
      const id = `${file.name}:${before.name}`;
      const current = after.get(before.name);
      if (Object.hasOwn(INTENDED_DECLARATION_CHANGES, id)) {
        seen.add(id);
        const expected = INTENDED_DECLARATION_CHANGES[id];
        if (expected === null) assert.equal(current, undefined, id);
        else {
          assert.ok(current, id);
          assert.equal(current.kind, before.kind, id);
          assert.equal(current.exported, before.exported, id);
          assert.equal(createHash("sha256").update(current.text).digest("hex"), expected, id);
        }
      } else {
        assert.ok(current, id);
        const { name, kind, text, exported } = current;
        assert.deepEqual({ name, kind, text, exported }, before, id);
      }
      after.delete(before.name);
    }
    assert.deepEqual([...after.keys()], [], `${file.name}: unexpected declarations`);
  }
  assert.deepEqual([...seen].sort(), Object.keys(INTENDED_DECLARATION_CHANGES).sort());
}

function liveFiles() {
  const existing = new Set(PRE_KEYED.map(file => file.name));
  const files = readAfterDirectory(path.join(REPO, "src/lib/data-subject-rights"));
  return files.filter(file => existing.has(file.name)).map(file => file.name === "erase.ts"
    ? { ...file, entryText: file.text, text: files.find(item => item.name === "erasure-orchestration.ts").text }
    : file);
}

test("#881 adds only the community organizer delegate to the reviewed DataSubjectDb", () => {
  const file = liveFiles().find(item => item.name === "subject.ts");
  const declaration = parseTopLevel(file.text, file.name).declarations.find(item => item.name === "DataSubjectDb");
  const previous = declaration.text.replace("  | 'communityPartnerOrganizer'\n", "");
  assert.notEqual(previous, declaration.text);
  assert.equal(createHash("sha256").update(previous).digest("hex"),
    "5da2560d2f3a7d55b1585a9e561d75fca96d4b41a3308d4de659515d8ba84707");
});

test("live split declarations preserve the pre-keyed baseline except explicit reviewed changes", () => {
  assertLiveDeclarations(liveFiles());
});

test("the live guard rejects missing, redirected or expanded erasure entry bridges", () => {
  for (const entryText of ["", ERASURE_ENTRY.replace("./erasure-orchestration", "./export"), `${ERASURE_ENTRY}export { exportDataSubject } from './export';\n`]) {
    const files = liveFiles().map(file => file.name === "erase.ts" ? { ...file, entryText } : file);
    assert.throws(() => assertLiveDeclarations(files), /exact erasure entry bridge/);
  }
});

test("the live guard rejects unlisted declarations in unchanged and activated modules", () => {
  for (const fileName of ["subject.ts", "erase.ts"]) {
    const files = liveFiles().map(file => file.name === fileName
      ? { ...file, text: `${file.text}\nconst unreviewedDeclaration = true;\n` } : file);
    assert.throws(() => assertLiveDeclarations(files), /unexpected declarations/);
  }
});

test("the live guard rejects drift in unchanged and intentionally changed declarations", () => {
  for (const [fileName, oldText, newText] of [
    ["subject.ts", "catalog orchestrator, and public export uses the collector.", "legacy erasure, and public export uses the collector."],
    ["subject.ts", 'reason?: RetentionReason', "reason?: 'UNREVIEWED_RETAINED_CODE'"],
    ["subject.ts", 'reason?: RetentionReason', 'reason?: UnreviewedReason'],
    ["subject.ts", "const ERASE_SERIALIZABLE_ATTEMPTS = 3", "const ERASE_SERIALIZABLE_ATTEMPTS = 4"],
    ["subject.ts", "  | 'newsletterSubscriber'", "  | 'sponsor'"],
    ["subject.ts", "const ERASE_DATA_SUBJECT_TX_TIMEOUT_MS = 60_000", "const ERASE_DATA_SUBJECT_TX_TIMEOUT_MS = 30_000"],
    ["erase.ts", "Erasure completed (no matching records; no-op).", "Different erasure note"],
    ["export.ts", "Export in progress", "Different export note"],
    ["erase.ts", "if (verification.pending)", "if (false && verification.pending)"],
    ["erase.ts", "error.code === 'P2028') throw new Error('ERASURE_TRANSACTION_TIMEOUT')", "error.code === 'P2028') throw new Error('ERASURE_FAILED')"],
    ["erase.ts", "request, passReceiptIds)", "request, undefined)"],
    ["export.ts", "EXPORT_ROW_LIMIT_EXCEEDED", "EXPORT_FAILED"],
    ["export.ts", "new SubjectExportError(requestId)", "new SubjectExportError(subjectEmail)"],
  ]) {
    const files = liveFiles().map(file => file.name === fileName ? { ...file, text: file.text.replace(oldText, newText) } : file);
    assert.ok(files.find(file => file.name === fileName).text.includes(newText));
    assert.throws(() => assertLiveDeclarations(files), undefined, fileName);
  }
});

// The activated entry must keep both the committed-pass and clean-snapshot signals.
test("the live guard rejects loss of verification account-retention evidence", () => {
  for (const [before, after] of [
    ["unverifiedAccountRowsRetained ||= verification.unverifiedAccountRowsRetained", "unverifiedAccountRowsRetained ||= false"],
    ["unverifiedAccountRowsRetained ||= verification.unverifiedAccountRowsRetained", "unverifiedAccountRowsRetained = verification.unverifiedAccountRowsRetained"],
    ["retentionNote(reason,", "retentionNote(undefined,"],
  ]) {
    const files = liveFiles().map(file => file.name === "erase.ts" ? { ...file, text: file.text.replace(before, after) } : file);
    assert.ok(files.find(file => file.name === "erase.ts").text.includes(after));
    assert.throws(() => assertLiveDeclarations(files), /erase.ts:eraseDataSubject/);
  }
});

test("export activation rejects removed legacy helpers and bundle drift", () => {
  for (const name of ["registrationsToCsv", "withOpenedRegistrationAnswers"]) {
    const old = PRE_KEYED.find(file => file.name === "export.ts").declarations.find(item => item.name === name).text;
    const files = liveFiles().map(file => file.name === "export.ts" ? { ...file, text: file.text + "\n" + old } : file);
    assert.throws(() => assertLiveDeclarations(files), undefined, name);
  }
  const files = liveFiles().map(file => file.name === "export.ts" ? { ...file, text: file.text.replace("formatVersion: 2", "formatVersion: 3") } : file);
  assert.throws(() => assertLiveDeclarations(files), /DataSubjectExportBundle/);
});

test("export cleanup rejects restoration of each removed volunteer serializer", () => {
  for (const [fileName, names] of Object.entries({"volunteers.ts":["serializeVolunteerProfile","serializeVolunteerGrant","serializeVolunteerAcceptance"]})) for (const name of names) {
    const old = PRE_KEYED.find(file => file.name === fileName).declarations.find(item => item.name === name).text;
    const files = liveFiles().map(file => file.name === fileName ? { ...file, text: file.text + "\n" + old } : file);
    assert.throws(() => assertLiveDeclarations(files), undefined, fileName + ":" + name);
  }
});
