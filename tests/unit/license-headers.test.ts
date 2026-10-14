/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Release guard for the AGPL-3.0-or-later relicense (#2105, #2238).
 *
 * Every first-party source file carries the copyright + SPDX header, no file
 * still carries the pre-relicense "All Rights Reserved" block, and the legal
 * files a public release needs are present. Fix a failure by running
 * `node scripts/add-copyright-headers.mjs`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  LEGACY_HEADER_MARKER,
  LICENSE_HEADER_MARKER,
  LICENSE_HEADER_PATHSPECS,
} from "../../scripts/license-header-paths.mjs";

function trackedFiles(pathspecs: string[]): string[] {
  return execFileSync("git", ["ls-files", "--", ...pathspecs], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((file) => existsSync(file));
}

describe("license headers", () => {
  it("every first-party source file carries the AGPL SPDX header", () => {
    const files = trackedFiles(LICENSE_HEADER_PATHSPECS);
    expect(files.length).toBeGreaterThan(1000);
    const missing = files.filter(
      (file) => !readFileSync(file, "utf8").slice(0, 600).includes(LICENSE_HEADER_MARKER)
    );
    expect(missing).toEqual([]);
  });

  it("no tracked file keeps the pre-relicense all-rights-reserved header", () => {
    const legacy = trackedFiles(["."]).filter(
      (file) =>
        file !== "scripts/license-header-paths.mjs" &&
        file !== "scripts/add-copyright-headers.mjs" &&
        file !== "tests/unit/license-headers.test.ts" &&
        /\.(ts|tsx|mjs|js|css|sh)$/.test(file) &&
        readFileSync(file, "utf8").includes(LEGACY_HEADER_MARKER)
    );
    expect(legacy).toEqual([]);
  });
});

describe("release legal files", () => {
  it("ships the AGPL text, NOTICE, and trademark policy", () => {
    expect(readFileSync("LICENSE", "utf8")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(readFileSync("NOTICE", "utf8")).toContain("Copyright (c) 2026 Mark R. Hinkle");
    expect(readFileSync("TRADEMARKS.md", "utf8")).toContain("ConferenceOS");
    expect(readFileSync("public/fonts/OFL.txt", "utf8")).toContain("SIL Open Font License");
  });

  it("declares AGPL-3.0-or-later in package.json", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { license?: string };
    expect(pkg.license).toBe("AGPL-3.0-or-later");
  });
});

describe("source code offer (AGPL section 13)", () => {
  it("defaults to the upstream repository and honors NEXT_PUBLIC_SOURCE_CODE_URL", async () => {
    const { DEFAULT_SOURCE_CODE_URL, sourceCodeUrl } = await import("@/lib/legal/notices");
    const previous = process.env.NEXT_PUBLIC_SOURCE_CODE_URL;
    try {
      delete process.env.NEXT_PUBLIC_SOURCE_CODE_URL;
      expect(sourceCodeUrl()).toBe(DEFAULT_SOURCE_CODE_URL);
      process.env.NEXT_PUBLIC_SOURCE_CODE_URL = "  https://example.org/fork  ";
      expect(sourceCodeUrl()).toBe("https://example.org/fork");
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_SOURCE_CODE_URL;
      else process.env.NEXT_PUBLIC_SOURCE_CODE_URL = previous;
    }
  });
});
