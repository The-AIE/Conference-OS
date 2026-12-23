/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

// Use ordinary Node resolution: Vitest aliases server-only to an empty module,
// which would hide the import failure seen by Playwright before test execution.
function importInNode(source: string) {
  return spawnSync(process.execPath, ["--import", "tsx", "--eval", source], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_OPTIONS: "" },
    encoding: "utf8",
    timeout: 15_000,
  });
}

it("loads the inventory entry point used by Playwright without server-only aliases", () => {
  const result = importInNode(`
    const assert = require("node:assert/strict");
    const inventory = require("./src/app/(public)/events/[eventSlug]/register/inventory-core.ts");
    assert.equal(typeof inventory.createRegistrationWithInventoryClient, "function");
    assert.equal(inventory.isInventorySerializationFailure({ code: "40001" }), true);
  `);
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

it.each(["prisma-retry", "db"])("keeps %s behind the server-only boundary", (module) => {
  const result = importInNode(`require("./src/lib/${module}.ts")`);
  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("This module cannot be imported from a Client Component module.");
});
