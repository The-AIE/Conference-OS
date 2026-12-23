/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * next.config.ts pulls in src/lib/security-headers.ts, which pulls in
 * tracker-hosts.ts. Next transpiles that graph with SWC path mapping.
 * An `@/` import inside src/lib is rewritten relative to that file and
 * does not resolve (`./src/lib/analytics-ids` from src/lib). A sibling
 * relative import does. This runs Next's own transpiler. A load failure
 * fails the test; it is never treated as a pass.
 *
 * Run: node --test scripts/next-config-tracker-graph.test.mjs
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("next.config loads the tracker host graph and emits the static security headers", async () => {
  const { transpileConfig } = require(
    "next/dist/build/next-config-ts/transpile-config.js",
  );
  let loaded;
  try {
    loaded = await transpileConfig({
      nextConfigPath: join(repoRoot, "next.config.ts"),
      dir: repoRoot,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    assert.fail(`next.config failed to load:\n${detail}`);
  }

  const config = loaded && typeof loaded === "object" && "default" in loaded && loaded.default
    ? loaded.default
    : loaded;
  assert.equal(typeof config.headers, "function");

  const rows = await config.headers();
  assert.ok(Array.isArray(rows) && rows.length > 0, "headers() returned no rows");
  // CSP script-src is applied per request in middleware, not in next.config
  // headers() (a second static CSP would combine with the nonce policy).
  // These two headers are returned by buildSecurityHeaders(), which cannot
  // evaluate unless tracker-hosts.ts and its sibling imports load.
  const headers = rows.flatMap((row) => (Array.isArray(row.headers) ? row.headers : []));
  const frame = headers.find((header) => header && header.key === "X-Frame-Options");
  const hsts = headers.find((header) => header && header.key === "Strict-Transport-Security");
  assert.equal(frame && frame.value, "DENY");
  assert.match(hsts && hsts.value, /max-age=63072000/);
});
