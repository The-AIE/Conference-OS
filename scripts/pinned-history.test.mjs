/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Run: node --test scripts/pinned-history.test.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  REPOSITORY_LOCATION_VARS,
  hasFullHistory,
  missingPinnedCommits,
  requirePinnedCommits,
} from "./lib/pinned-history.mjs";

const ABSENT = "0123456789abcdef0123456789abcdef01234567";
// Fixture repositories must not pick up the host's git config (a global
// init.defaultObjectFormat=sha256 would produce 64-hex commit ids) or an
// inherited GIT_DIR, which would point fixture setup at the caller's repo.
const FIXTURE_GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
for (const name of REPOSITORY_LOCATION_VARS) delete FIXTURE_GIT_ENV[name];

function withRepo(run, content = "a\n") {
  const dir = mkdtempSync(join(tmpdir(), "pinned-history-"));
  try {
    const git = (...args) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", env: FIXTURE_GIT_ENV }).trim();
    git("init", "-q", "--object-format=sha1");
    writeFileSync(join(dir, "a.txt"), content);
    git("add", "a.txt");
    git("-c", "user.name=Example", "-c", "user.email=example@example.invalid", "commit", "-q", "-m", "fixture");
    run(dir, git("rev-parse", "HEAD"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("reports only the pinned commits that are absent", () => {
  withRepo((cwd, head) => {
    assert.deepEqual(missingPinnedCommits([head], { cwd, env: {} }), []);
    assert.deepEqual(missingPinnedCommits([head, ABSENT], { cwd, env: {} }), [ABSENT]);
  });
});

test("a missing pinned commit fails closed under CI=true", () => {
  withRepo((cwd, head) => {
    assert.deepEqual(missingPinnedCommits([head], { cwd, env: { CI: "true" } }), []);
    assert.throws(() => missingPinnedCommits([ABSENT], { cwd, env: { CI: "true" } }), /missing from this CI checkout.*fetch-depth: 0/);
  });
});

test("rejects a pin that is not a full SHA", () => {
  withRepo((cwd) => {
    for (const sha of ["main", "HEAD", ABSENT.slice(1), `${ABSENT}0`, ABSENT.toUpperCase()]) {
      assert.throws(() => missingPinnedCommits([sha], { cwd, env: {} }), /40 hex/);
    }
  });
});

test("hasFullHistory is false in a shallow clone and fails closed there under CI=true", () => {
  withRepo((cwd) => {
    assert.equal(hasFullHistory({ cwd, env: { CI: "true" } }), true);
    const shallow = mkdtempSync(join(tmpdir(), "pinned-history-shallow-"));
    try {
      execFileSync("git", ["clone", "-q", "--depth", "1", `file://${cwd}`, shallow], { env: FIXTURE_GIT_ENV });
      assert.equal(hasFullHistory({ cwd: shallow, env: {} }), false);
      assert.throws(() => hasFullHistory({ cwd: shallow, env: { CI: "true" } }), /shallow.*fetch-depth: 0/);
    } finally {
      rmSync(shallow, { recursive: true, force: true });
    }
  });
});

test("requirePinnedCommits skips with the missing SHAs outside CI and proceeds when present", () => {
  withRepo((cwd, head) => {
    const skipped = [];
    const t = { skip: (message) => skipped.push(message) };
    assert.equal(requirePinnedCommits(t, [head], { cwd, env: {} }), true);
    assert.deepEqual(skipped, []);
    assert.equal(requirePinnedCommits(t, [ABSENT], { cwd, env: {} }), false);
    assert.equal(skipped.length, 1);
    assert.match(skipped[0], new RegExp(ABSENT));
    assert.throws(() => requirePinnedCommits(t, [ABSENT], { cwd, env: { CI: "true" } }), /fetch-depth: 0/);
  });
});

test("probes the cwd repository even when GIT_DIR points elsewhere", () => {
  withRepo((cwd, head) => {
    withRepo((other, otherHead) => {
      assert.notEqual(otherHead, head);
      const saved = process.env.GIT_DIR;
      process.env.GIT_DIR = join(other, ".git");
      try {
        assert.deepEqual(missingPinnedCommits([head], { cwd, env: {} }), []);
        assert.equal(hasFullHistory({ cwd, env: {} }), true);
      } finally {
        if (saved === undefined) delete process.env.GIT_DIR;
        else process.env.GIT_DIR = saved;
      }
    }, "decoy\n");
  });
});
