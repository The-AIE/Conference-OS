/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const path = "scripts/invoice-dispute-proof.test.mjs";
function reachable(source: string) {
  for (const entry of [
    'import "../tests/integration/invoice-dispute-mutations.test.mjs";',
    '"tests/integration/invoice-dispute-history.integration.ts"',
    '"tests/integration/invoice-capture-index.integration.ts"',
    'run(process.execPath, ["tests/integration/invoice-dispute-mutations.mjs"]);',
    'run("npx", ["vitest", "run", "--config", "vitest.integration.config.ts",',
    'COS_REQUIRE_POSTGRES: "1"',
  ]) if (!source.includes(entry)) throw new Error("Required dispute proof missing");
}
it("keeps PostgreSQL, exact index and isolated mutations reachable from the required scripts glob", () => {
  expect(path).toMatch(/^scripts\/[^/]+\.test\.mjs$/);
  const source = readFileSync(path, "utf8"); expect(() => reachable(source)).not.toThrow();
  for (const needle of ["invoice-dispute-history.integration.ts", "invoice-capture-index.integration.ts", "invoice-dispute-mutations.mjs", "invoice-dispute-mutations.test.mjs", "COS_REQUIRE_POSTGRES"])
    expect(() => reachable(source.replace(needle, "removed"))).toThrow("Required dispute proof missing");
});
