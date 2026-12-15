/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  findForbiddenTestHistoryCommands,
  scanUnitTestsForPinnedHistory,
} from "./shallow-test-history-guard.mjs";

const PINNED_SHA = "1".repeat(40);

test("unit tests do not shell out to pinned Git history", () => {
  assert.deepEqual(scanUnitTestsForPinnedHistory(), []);
});

for (const command of ["show", "cat-file", "log"]) {
  test(`guard rejects git ${command} in a unit test`, () => {
    const source = `
      import { execFileSync } from "node:child_process";
      const pinned = "${PINNED_SHA}";
      execFileSync("git", ["${command}", pinned]);
    `;
    assert.deepEqual(
      findForbiddenTestHistoryCommands("tests/unit/mutant.test.ts", source),
      [
        {
          command,
          line: 4,
          path: "tests/unit/mutant.test.ts",
        },
      ],
    );
  });
}
