/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { parseSignoffs, validateCommitSignoff } from "./check-dco.mjs";

test("accepts a commit whose sign-off exactly matches the author identity", () => {
  const result = validateCommitSignoff({
    message: "fix: thing\n\nSigned-off-by: Jane Dev <jane@example.com>",
    authorName: "Jane Dev",
    authorEmail: "jane@example.com",
  });
  assert.equal(result.valid, true);
});

test("rejects a commit with no sign-off trailer", () => {
  const result = validateCommitSignoff({
    message: "fix: thing",
    authorName: "Jane Dev",
    authorEmail: "jane@example.com",
  });
  assert.equal(result.valid, false);
});

test("rejects a sign-off from a different human identity", () => {
  const result = validateCommitSignoff({
    message: "fix: thing\n\nSigned-off-by: Someone Else <other@example.com>",
    authorName: "Jane Dev",
    authorEmail: "jane@example.com",
  });
  assert.equal(result.valid, false);
});

test("accepts dependabot[bot]'s consistent split author/signoff identity", () => {
  const result = validateCommitSignoff({
    message:
      "chore(deps): bump foo\n\nSigned-off-by: dependabot[bot] <support@github.com>",
    authorName: "dependabot[bot]",
    authorEmail: "49699333+dependabot[bot]@users.noreply.github.com",
  });
  assert.equal(result.valid, true);
});

test("still rejects dependabot[bot] commits missing any sign-off", () => {
  const result = validateCommitSignoff({
    message: "chore(deps): bump foo",
    authorName: "dependabot[bot]",
    authorEmail: "49699333+dependabot[bot]@users.noreply.github.com",
  });
  assert.equal(result.valid, false);
});

test("does not extend the bot exemption to an unrelated noreply address", () => {
  const result = validateCommitSignoff({
    message:
      "chore: thing\n\nSigned-off-by: dependabot[bot] <support@github.com>",
    authorName: "Someone",
    authorEmail: "someone@users.noreply.github.com",
  });
  assert.equal(result.valid, false);
});

test("parseSignoffs extracts only Signed-off-by trailers from the trailing block", () => {
  const signoffs = parseSignoffs(
    "subject\n\nbody text\n\nCo-Authored-By: X <x@example.com>\nSigned-off-by: Y <y@example.com>"
  );
  assert.deepEqual(signoffs, [{ name: "Y", email: "y@example.com" }]);
});
