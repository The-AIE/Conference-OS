/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  TRUSTED_CALLER_FILE_PATH,
  TRUSTED_EVENT_NAME,
  assertTrustedCaller,
} from "./neon-rehearsal-cow-guard.mjs";

// GitHub reports the repository as it is named today. Owner and repository
// names are case-insensitive on GitHub, so the guard must accept the
// canonical casing without accepting any other repository or workflow file.
const CANONICAL = "The-AIE/Conference-OS";

function ctx(overrides = {}) {
  const repository = overrides.repository ?? CANONICAL;
  return {
    eventName: TRUSTED_EVENT_NAME,
    repository,
    workflowRef:
      overrides.workflowRef ??
      `${repository}/${TRUSTED_CALLER_FILE_PATH}@refs/heads/main`,
    jobId: "provision",
  };
}

test("accepts the repository under its current GitHub casing", () => {
  assert.doesNotThrow(() => assertTrustedCaller(ctx()));
  assert.doesNotThrow(() =>
    assertTrustedCaller(ctx({ repository: "the-aie/conference-os" }))
  );
});

test("still refuses any other repository", () => {
  for (const repository of [
    "The-AIE/Conference-OS-private",
    "The-AIE/conference-os-private",
    "Other/Conference-OS",
    "The-AIE/Conference-OS.evil",
    "",
  ]) {
    assert.throws(() => assertTrustedCaller(ctx({ repository })), /refusing repository/);
  }
});

test("still refuses a caller workflow from another repository or file", () => {
  assert.throws(
    () =>
      assertTrustedCaller(
        ctx({
          workflowRef: `Other/Conference-OS/${TRUSTED_CALLER_FILE_PATH}@refs/heads/main`,
        })
      ),
    /refusing caller workflow/
  );
  assert.throws(
    () =>
      assertTrustedCaller(
        ctx({
          workflowRef: `${CANONICAL}/.github/workflows/Neon-Schema-Rehearsal.yml@refs/heads/main`,
        })
      ),
    /refusing (workflow file path|caller workflow)/
  );
  assert.throws(
    () =>
      assertTrustedCaller(
        ctx({
          workflowRef: `${CANONICAL}/${TRUSTED_CALLER_FILE_PATH}@refs/pull/39/merge`,
        })
      ),
    /refusing caller ref/
  );
});
