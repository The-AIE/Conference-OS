/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// #2412 PR 3: src/lib/db.ts reaches the committed install map only through a
// static JSON import, so Next bundles it into the serverless function. The
// Preview smoke (.github/workflows/preview-deploy-smoke.yml, tests/preview-deploy)
// renders database-backed routes on a deployed Preview, which fails if that
// bundled import were missing at runtime.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("db.ts reaches the bundled install map", () => {
  it("db.ts imports the database-url guard", () => {
    expect(read("src/lib/db.ts")).toMatch(/from\s+["']@\/lib\/database-url["']/);
  });

  it("database-url imports the protected-host module", () => {
    expect(read("src/lib/database-url.ts")).toMatch(
      /from\s+["']\.\/protected-database-hosts["']/,
    );
  });

  it("the protected-host module statically imports the committed map", () => {
    expect(read("src/lib/protected-database-hosts.ts")).toMatch(
      /import\s+\w+\s+from\s+["']\.\.\/\.\.\/config\/install-database-map\.json["']/,
    );
  });

  it("the Preview smoke renders a database-backed route", () => {
    expect(read("tests/preview-deploy/routes.spec.ts")).toMatch(/\/speakers/);
  });
});
