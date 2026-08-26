/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyDigestsToManifestRaw,
  computeManifestDigests,
  REAL_CONTENT_MANIFEST_REL,
  updateRealContentManifestDigests,
} from "./update-real-content-manifest-digests.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function independentSha256(absPath) {
  return createHash("sha256").update(readFileSync(absPath)).digest("hex");
}

function prefixBeforeDigests(raw) {
  const idx = raw.indexOf('\n  "digests"');
  assert.ok(idx > 0, "expected a top-level digests field");
  return raw.slice(0, idx).replace(/,\s*$/, "");
}

describe("update-real-content-manifest-digests", () => {
  it("package.json wires the sanctioned updater command", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8")
    );
    assert.equal(
      pkg.scripts["manifest:real-content-digests"],
      "node scripts/update-real-content-manifest-digests.mjs"
    );
  });

  it("round-trips digests and leaves every other field byte-identical", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "manifest-digest-update-"));
    const relA = "archive/one.json";
    const relB = "archive/two.json";
    mkdirSync(path.join(dir, "archive"), { recursive: true });
    mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
    const absA = path.join(dir, relA);
    const absB = path.join(dir, relB);
    writeFileSync(absA, JSON.stringify({ name: "One", company: "Mistral AI" }) + "\n");
    writeFileSync(absB, Buffer.from([0, 1, 2, 255, 10]));

    const manifestRel = REAL_CONTENT_MANIFEST_REL;
    const manifestPath = path.join(dir, manifestRel);
    const description =
      "Seed-data paths that hold real, sourced conference content — not invented fixtures.";
    const provenanceNotes = [
      "note-one: sourced, not a fixture",
      "note-two: byte-identical field",
    ];
    const paths = [relA, relB];
    const before = `${JSON.stringify(
      { description, provenanceNotes, paths },
      null,
      2
    )}\n`;
    writeFileSync(manifestPath, before);

    const logs = [];
    const written = updateRealContentManifestDigests({
      root: dir,
      log: (line) => logs.push(line),
    });
    assert.match(logs.join("\n"), /updated 2 digests/);

    const expectedA = independentSha256(absA);
    const expectedB = independentSha256(absB);
    assert.equal(written[relA], expectedA);
    assert.equal(written[relB], expectedB);

    const after = readFileSync(manifestPath, "utf8");
    const parsedAfter = JSON.parse(after);
    assert.equal(parsedAfter.description, description);
    assert.deepEqual(parsedAfter.provenanceNotes, provenanceNotes);
    assert.deepEqual(parsedAfter.paths, paths);
    assert.equal(parsedAfter.digests[relA], expectedA);
    assert.equal(parsedAfter.digests[relB], expectedB);

    const beforeCore = before.replace(/\s*\}\s*$/, "");
    assert.equal(prefixBeforeDigests(after), beforeCore);

    writeFileSync(absA, JSON.stringify({ name: "One-mutated", company: "Anthropic" }) + "\n");
    const prefixBeforeRefresh = prefixBeforeDigests(after);
    const refreshed = updateRealContentManifestDigests({
      root: dir,
      log: () => {},
    });
    const afterRefresh = readFileSync(manifestPath, "utf8");
    const parsedRefresh = JSON.parse(afterRefresh);
    assert.equal(parsedRefresh.description, description);
    assert.deepEqual(parsedRefresh.provenanceNotes, provenanceNotes);
    assert.deepEqual(parsedRefresh.paths, paths);
    assert.equal(prefixBeforeDigests(afterRefresh), prefixBeforeRefresh);
    assert.equal(refreshed[relA], independentSha256(absA));
    assert.notEqual(refreshed[relA], expectedA);
    assert.equal(refreshed[relB], expectedB);
  });

  it("computeManifestDigests hashes raw bytes, not re-serialized JSON", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "manifest-digest-raw-"));
    const rel = "archive/pretty.json";
    mkdirSync(path.join(dir, "archive"), { recursive: true });
    const abs = path.join(dir, rel);
    const pretty = '{\n  "company": "Mistral AI"\n}\n';
    writeFileSync(abs, pretty);
    const fromHelper = computeManifestDigests([rel], dir)[rel];
    const fromCrypto = createHash("sha256").update(Buffer.from(pretty)).digest("hex");
    assert.equal(fromHelper, fromCrypto);

    writeFileSync(abs, JSON.stringify({ company: "Mistral AI" }));
    const compact = computeManifestDigests([rel], dir)[rel];
    assert.notEqual(compact, fromHelper);
  });

  it("applyDigestsToManifestRaw does not reserialize sibling fields", () => {
    const raw = `{
  "description": "keep me",
  "provenanceNotes": [
    "untouched"
  ],
  "paths": [
    "archive/a.json"
  ]
}
`;
    const next = applyDigestsToManifestRaw(raw, {
      "archive/a.json": "abc",
    });
    assert.equal(
      prefixBeforeDigests(next),
      raw.replace(/\s*\}\s*$/, "")
    );
    assert.equal(JSON.parse(next).description, "keep me");
    assert.deepEqual(JSON.parse(next).provenanceNotes, ["untouched"]);
    assert.deepEqual(JSON.parse(next).paths, ["archive/a.json"]);
    assert.equal(JSON.parse(next).digests["archive/a.json"], "abc");
  });
});
