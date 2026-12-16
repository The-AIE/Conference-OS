/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { publicSurface as dataSubjectSurface } from "./check-data-subject-rights-split.mjs";
import { publicSurface as installSurface } from "./check-install-updates-split.mjs";
import { exportSurface, importSpecifiers, verifySplitBaseSurfaces, verifySurface } from "./split-base-surface-guard.mjs";

test("committed split-base surfaces match their pinned full-history sources", () => {
  assert.doesNotThrow(() => verifySplitBaseSurfaces());
});

test("coordinated expected and fixture edits cannot authorize export drift", () => {
  for (const name of ["data-subject-rights", "install-updates"]) {
    const fixture = JSON.parse(readFileSync(`tests/fixtures/split-base-surfaces/${name}.json`, "utf8"));
    const current = JSON.stringify(fixture);
    const mutated = { ...fixture, all: [...fixture.all, "CoordinatedAddition"], values: [...fixture.values, "CoordinatedAddition"] };
    const surface = { fixture: `tests/fixtures/split-base-surfaces/${name}.json`, source: "mutated-production.ts", kind: "exports", sha: "pr-controlled" };
    assert.doesNotThrow(() => verifySurface(surface, fixture, () => current));
    assert.throws(() => verifySurface(surface, mutated, () => current), /origin\/main/);
    assert.doesNotThrow(() => verifySurface(surface, fixture, () => current));
  }
});

test("all split guards share one fail-closed public-surface contract", () => {
  const source = `
    const local = 1;
    type LocalType = string;
    export { local, type LocalType };
    export function overloaded(value: string): string;
    export function overloaded(value: number): number;
    export function overloaded(value: string | number) { return value; }
    export interface Shape { value: string }
    export const visible = 1;
  `;
  const expected = {
    all: ["local", "LocalType", "overloaded", "Shape", "visible"],
    values: ["local", "overloaded", "visible"],
    types: ["LocalType", "Shape"],
  };
  assert.deepEqual(exportSurface("fixture.ts", source), expected);
  assert.deepEqual(dataSubjectSurface(source, "fixture.ts"), expected);
  assert.deepEqual(installSurface(source, "fixture.ts"), expected);
  for (const invalid of ["", "const hidden = 1;", "export const broken = ;"]) {
    assert.throws(() => exportSurface("fixture.ts", invalid), /cannot|no exports|diagnostic|parse/);
    assert.throws(() => dataSubjectSurface(invalid, "fixture.ts"), /cannot|no exports|diagnostic|parse/);
    assert.throws(() => installSurface(invalid, "fixture.ts"), /cannot|no exports|diagnostic|parse/);
  }
});

test("surface parsing fails closed when supported diagnostic plumbing is unavailable", () => {
  assert.throws(
    () => exportSurface("fixture.ts", "export const value = 1;", () => undefined),
    /diagnostic.*unavailable/,
  );
});

test("import surface handles values, types, exports, dynamic imports, and requires", () => {
  const source = `
    import value from "value-package";
    import type { Shape } from "type-package";
    export { value as renamed } from "export-package";
    const lazy = import("dynamic-package");
    const legacy = require("require-package");
  `;
  assert.deepEqual(importSpecifiers("fixture.ts", source), [
    "dynamic-package", "export-package", "require-package", "type-package", "value-package",
  ]);
});

test("an independent current-main fixture rejects one exact coordinated mutation and accepts an honest advance", () => {
  const fixture = JSON.parse(readFileSync("tests/fixtures/split-base-surfaces/install-updates.json", "utf8"));
  const surface = { fixture: "tests/fixtures/split-base-surfaces/install-updates.json", kind: "exports" };
  const current = JSON.stringify(fixture);
  assert.doesNotThrow(() => verifySurface(surface, fixture, () => current));
  const mutated = { ...fixture, all: [...fixture.all, "CoordinatedAddition"], values: [...fixture.values, "CoordinatedAddition"] };
  assert.throws(() => verifySurface(surface, mutated, () => current), /origin\/main/);
  const advanced = JSON.stringify(mutated);
  assert.doesNotThrow(() => verifySurface(surface, mutated, () => advanced));
  assert.doesNotThrow(() => verifySurface(surface, fixture, () => current));
});
