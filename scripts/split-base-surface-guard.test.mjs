/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { verifySplitBaseSurfaces, verifySurface } from "./split-base-surface-guard.mjs";

test("committed split-base surfaces match their pinned full-history sources", () => {
  assert.doesNotThrow(() => verifySplitBaseSurfaces());
});

test("coordinated expected and fixture edits cannot authorize export drift", () => {
  for (const name of ["data-subject-rights", "install-updates"]) {
    const fixture = JSON.parse(readFileSync(`tests/fixtures/split-base-surfaces/${name}.json`, "utf8"));
    const mutated = { ...fixture, all: [...fixture.all, "CoordinatedAddition"], values: [...fixture.values, "CoordinatedAddition"] };
    const source = `export const ${fixture.values[0]} = 1;`;
    assert.throws(() => verifySurface({ fixture: `${name}.json`, source: "base.ts", kind: "exports", sha: fixture.sha }, mutated, () => source), /drifted/);
  }
});
