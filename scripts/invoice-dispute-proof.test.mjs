/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "../tests/integration/invoice-dispute-mutations.test.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
// Required scripts/*.test.mjs gate: actual disposable PostgreSQL, then isolated mutants.
// Missing binaries, skipped proofs, interruption and timeout all fail this gate.
function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, COS_REQUIRE_POSTGRES: "1" },
    timeout: 900_000, maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.error, undefined, "dispute proof could not execute");
  assert.equal(result.signal, null, "dispute proof interrupted");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}
test("required invoice dispute PostgreSQL and mutation proofs", { timeout: 1_000_000 }, () => {
  run("npx", ["vitest", "run", "--config", "vitest.integration.config.ts",
    "tests/integration/invoice-dispute-history.integration.ts", "tests/integration/invoice-capture-index.integration.ts", "--maxWorkers=2"]);
  run(process.execPath, ["tests/integration/invoice-dispute-mutations.mjs"]);
});
