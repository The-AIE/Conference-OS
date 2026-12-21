/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const SHARP_LIBVIPS = /^node_modules\/@img\/sharp-libvips-[^/]+$/;
const SHARP_PLATFORM = /^node_modules\/@img\/sharp-(?!libvips-)[^/]+$/;

test("Sharp platform binaries stay optional for production installs", async () => {
  const packageLock = JSON.parse(
    await readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
  );
  const packages = packageLock.packages ?? {};
  const sharp = packages["node_modules/sharp"];
  assert.ok(sharp, "node_modules/sharp is absent");
  assert.equal(sharp.version, "0.35.5");
  assert.equal(sharp.devOptional, true);
  assert.equal(Object.hasOwn(sharp, "dev"), false);

  const platforms = Object.entries(packages).filter(
    ([lockPath]) => SHARP_PLATFORM.test(lockPath) || SHARP_LIBVIPS.test(lockPath),
  );
  const sharpPlatforms = platforms.filter(([lockPath]) => SHARP_PLATFORM.test(lockPath));
  const libvipsPlatforms = platforms.filter(([lockPath]) => SHARP_LIBVIPS.test(lockPath));
  assert.ok(sharpPlatforms.length > 0, "expected @img/sharp-* platform packages");
  assert.ok(libvipsPlatforms.length > 0, "expected @img/sharp-libvips-* platform packages");

  const offenders = [];
  for (const [lockPath, entry] of platforms) {
    const expectedVersion = SHARP_LIBVIPS.test(lockPath) ? "1.3.4" : "0.35.5";
    const problems = [];
    if (entry?.version !== expectedVersion) problems.push(`version ${entry?.version}`);
    if (entry?.optional !== true) problems.push("missing optional: true");
    if (Object.hasOwn(entry ?? {}, "dev")) problems.push(`dev: ${JSON.stringify(entry.dev)}`);
    if (problems.length > 0) offenders.push(`${lockPath}: ${problems.join(", ")}`);
  }

  assert.deepEqual(offenders, []);
});
