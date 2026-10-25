/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// #2412 PR 2: the committed install map is the only source. No environment
// variable or CLI flag selects another map, and the example map stays a valid
// template for forks.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import exampleMap from "../../config/install-database-map.example.json";
import { parseArgs as parsePromoteArgs } from "../../scripts/promote-install.mjs";
import { parseArgs as parseRehearseArgs } from "../../scripts/rehearse-install-upgrade.mjs";
import { parseArgs as parseResolveArgs } from "../../scripts/resolve-deployment-database-url.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("no loader environment variables", () => {
  it("appears only in tests and docs", () => {
    const result = spawnSync(
      "git",
      [
        "grep",
        "-l",
        "-E",
        "INSTALL_DATABASE_MAP_(JSON|PATH)",
        "--",
        ".",
        ":(exclude)tests",
        ":(exclude)docs",
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    // git grep exits 1 when nothing matches.
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout.trim()).toBe("");
  });

  it("has no scripts/install-database-map loader", () => {
    const result = spawnSync(
      "git",
      ["ls-files", "scripts/install-database-map.mjs", "scripts/install-database-map.d.ts"],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(result.stdout.trim()).toBe("");
  });
});

describe("operator CLIs take no alternate map", () => {
  it("rejects --map", () => {
    expect(() => parseResolveArgs(["--map", "x.json"])).toThrow();
    expect(() => parseResolveArgs(["--map=x.json"])).toThrow();
    expect(() => parsePromoteArgs(["--map", "x.json"])).toThrow();
    expect(() => parseRehearseArgs(["--map", "x.json"])).toThrow();
  });
});

describe("the example install map is a valid template", () => {
  const installs = Object.entries(exampleMap.installs) as Array<
    [string, { slug?: string; neon: { production: { endpointFingerprint?: string } } }]
  >;

  it("has at least one install with a production fingerprint each", () => {
    expect(installs.length).toBeGreaterThan(0);
    for (const [key, install] of installs) {
      expect(install.neon.production.endpointFingerprint, key).toMatch(/^ep-example-/);
    }
  });

  it("has one canonical install", () => {
    expect(installs.filter(([, install]) => install.slug === "canonical")).toHaveLength(1);
  });
});
