/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertNamedMutationKilled } from "./invoice-dispute-mutations.mjs";
const file = "tests/integration/invoice-dispute-history.integration.ts", title = "named behavioral case";
const assertion = (name, status, messages = []) => ({ title: name, fullName: `suite ${name}`, status, failureMessages: messages });
const failure = assertion(title, "failed", ["AssertionError: expected blocked seat"]);
const result = assertions => ({ status: 1, output: `${title}\nFAIL ${file}\nAssertionError`, report: {
  testResults: [{ name: `/repo/${file}`, assertionResults: assertions }],
} });
test("accepts only the exact named behavioral failure", () => {
  assert.doesNotThrow(() => assertNamedMutationKilled(result([failure, assertion("unselected", "pending")]), file, title));
  assert.doesNotThrow(() => assertNamedMutationKilled(result([assertion(title, "failed", [
    'Error: promise resolved "{ handled: true }" instead of rejecting',
  ])]), file, title));
});
test("a passing named case and failing other case cannot false-kill", () => {
  assert.throws(() => assertNamedMutationKilled(result([assertion(title, "passed"), assertion("other", "failed", ["AssertionError"])]), file, title));
});
test("rejects absent duplicate wrong-file and compilation-only results", () => {
  for (const rows of [[], [failure, failure], [assertion(title, "failed", ["SyntaxError"])], [failure, assertion("other", "passed")]]) {
    assert.throws(() => assertNamedMutationKilled(result(rows), file, title));
  }
  const wrong = result([failure]); wrong.report.testResults[0].name = "/repo/other.ts";
  assert.throws(() => assertNamedMutationKilled(wrong, file, title));
  assert.throws(() => assertNamedMutationKilled({ ...result([failure]), status: 0 }, file, title));
});
