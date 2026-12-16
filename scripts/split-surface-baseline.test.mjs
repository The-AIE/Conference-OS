/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadAnchoredExportSurface,
  readOriginMainFile,
  readOriginMainMiddlewareSources,
  validateExportSurface,
} from "./lib/split-surface-baseline.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = [
  "tests/fixtures/split-base-surfaces/data-subject-rights.json",
  "tests/fixtures/split-base-surfaces/install-updates.json",
];

function showOriginMain(relativePath) {
  return execFileSync("git", ["show", `origin/main:${relativePath}`], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function listOriginMainMiddlewareFiles() {
  const modules = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", "origin/main", "--", "src/lib/middleware"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  )
    .trim()
    .split("\n")
    .filter((name) => name.endsWith(".ts"));
  return ["src/middleware.ts", ...modules];
}

for (const fixturePath of FIXTURES) {
  test(`${fixturePath} is byte-anchored to current origin/main`, () => {
    const expected = showOriginMain(fixturePath);
    const origin = readOriginMainFile(ROOT, fixturePath);
    assert.equal(origin.text, expected, fixturePath);
    assert.equal(origin.source, `git show origin/main:${fixturePath}`);

    const anchored = loadAnchoredExportSurface(ROOT, fixturePath);
    assert.equal(anchored.bytes, expected, fixturePath);
    assert.equal(anchored.source, `git show origin/main:${fixturePath}`);
  });
}

test("middleware baseline bytes and paths come directly from current origin/main", () => {
  const expectedFiles = listOriginMainMiddlewareFiles();
  const expectedSources = expectedFiles.map((name) => ({
    name,
    source: showOriginMain(name),
  }));
  const actual = readOriginMainMiddlewareSources(ROOT);

  assert.deepEqual(actual.files, expectedSources);
  assert.deepEqual(actual.sources, [
    "git ls-tree -r --name-only origin/main -- src/lib/middleware",
    ...expectedFiles.map((name) => `git show origin/main:${name}`),
  ]);
});

for (const fixturePath of FIXTURES) {
  test(`${fixturePath} cannot replace current-main evidence`, () => {
    const independent = showOriginMain(fixturePath);
    const production = readOriginMainFile(ROOT, fixturePath);
    assert.equal(production.text, independent, `${fixturePath} must not read its working-tree copy`);
  });
}

test("a working-tree middleware addition cannot replace current-main evidence", () => {
  const independentFiles = listOriginMainMiddlewareFiles();
  const independentSources = independentFiles.map((name) => ({
    name,
    source: showOriginMain(name),
  }));
  const production = readOriginMainMiddlewareSources(ROOT);
  assert.deepEqual(
    production.files,
    independentSources,
    "middleware additions in the working tree must not widen the current-main baseline",
  );
});

test("export-surface validation fails closed on duplicates and partition drift", () => {
  assert.deepEqual(
    validateExportSurface(
      { all: ["value", "Shape"], values: ["value"], types: ["Shape"] },
      "fixture",
    ),
    { all: ["value", "Shape"], values: ["value"], types: ["Shape"] },
  );
  assert.throws(
    () => validateExportSurface(
      { all: ["value", "value"], values: ["value"], types: ["Shape"] },
      "fixture",
    ),
    /fixture: export surface all contains a duplicate name/,
  );
  assert.throws(
    () => validateExportSurface(
      { all: ["value", "Shape"], values: ["value"], types: ["Other"] },
      "fixture",
    ),
    /fixture: export surface partition drifted; unclassified \[Shape\]; extra \[Other\]/,
  );
});

test("current-main read failures pin their source attribution", () => {
  const outsideRepo = mkdtempSync(path.join(tmpdir(), "split-surface-baseline-"));
  assert.throws(
    () => readOriginMainFile(outsideRepo, "fixture.json"),
    /cannot read current-main split surface from git show origin\/main:fixture\.json/,
  );
});
