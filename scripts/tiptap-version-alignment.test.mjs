/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const ALIGNED_PACKAGES = [
  "@tiptap/core",
  "@tiptap/pm",
  "@tiptap/react",
  "@tiptap/starter-kit",
];

function directTiptapRanges(packageJson) {
  const deps = {
    ...packageJson.dependencies,
    ...packageJson.devDependencies,
    ...packageJson.optionalDependencies,
  };
  return Object.entries(deps)
    .filter(([name]) => name.startsWith("@tiptap/"))
    .sort(([left], [right]) => left.localeCompare(right));
}

function lockPackageName(lockPath) {
  const marker = "node_modules/";
  const index = lockPath.lastIndexOf(marker);
  if (index === -1) return null;
  return lockPath.slice(index + marker.length);
}

function installations(packageLock, name) {
  const found = [];
  for (const [lockPath, entry] of Object.entries(packageLock.packages ?? {})) {
    if (lockPackageName(lockPath) !== name || typeof entry?.version !== "string") {
      continue;
    }
    found.push({
      lockPath,
      version: entry.version,
      nested: lockPath !== `node_modules/${name}`,
    });
  }
  return found;
}

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return null;
  return match.slice(1).map(Number);
}

function rangeSatisfies(range, version) {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  const [major, minor, patch] = parsed;
  const exact = parseVersion(range);
  if (exact) {
    return version === range;
  }
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!caret) return false;
  const [, rangeMajor, rangeMinor, rangePatch] = caret.map(Number);
  if (major !== rangeMajor) return false;
  if (rangeMajor > 0) {
    if (minor < rangeMinor) return false;
    if (minor === rangeMinor && patch < rangePatch) return false;
    return true;
  }
  if (minor !== rangeMinor) return false;
  return patch >= rangePatch;
}

test("direct Tiptap ranges agree and resolve to one core version", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const packageLock = JSON.parse(
    await readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
  );

  const direct = directTiptapRanges(packageJson);
  assert.ok(direct.length > 0, "package.json has no direct @tiptap/* dependencies");

  const ranges = new Set(direct.map(([, range]) => range));
  assert.equal(
    ranges.size,
    1,
    `direct @tiptap/* ranges disagree: ${direct.map(([name, range]) => `${name}@${range}`).join(", ")}`,
  );

  const rootDeps = packageLock.packages?.[""]?.dependencies ?? {};
  for (const [name, range] of direct) {
    assert.equal(
      rootDeps[name],
      range,
      `lockfile root range for ${name} does not match package.json`,
    );
  }

  const core = installations(packageLock, "@tiptap/core");
  const coreVersions = [...new Set(core.map((item) => item.version))];
  assert.equal(
    coreVersions.length,
    1,
    `direct @tiptap/* ranges resolve to more than one @tiptap/core version: ${coreVersions.join(", ")}`,
  );
  const [coreVersion] = coreVersions;

  const pm = installations(packageLock, "@tiptap/pm");
  const topLevelPm = pm.find((item) => !item.nested);
  assert.ok(topLevelPm, "lockfile is missing top-level @tiptap/pm");
  for (const item of pm.filter((entry) => entry.nested)) {
    assert.equal(
      item.version,
      topLevelPm.version,
      `nested @tiptap/pm ${item.version} remains beside top-level @tiptap/pm ${topLevelPm.version} at ${item.lockPath}`,
    );
  }

  for (const name of ALIGNED_PACKAGES) {
    const installed = installations(packageLock, name);
    const versions = [...new Set(installed.map((item) => item.version))];
    assert.equal(
      versions.length,
      1,
      `${name} resolves to ${versions.join(", ") || "nothing"}`,
    );
    assert.equal(
      versions[0],
      coreVersion,
      `${name} is not on the single @tiptap/core version ${coreVersion}`,
    );
  }

  const [agreedRange] = ranges;
  assert.equal(
    rangeSatisfies(agreedRange, coreVersion),
    true,
    `resolved @tiptap/core ${coreVersion} does not satisfy the agreed direct range ${agreedRange}`,
  );
});
