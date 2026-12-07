/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";

/**
 * Some proofs compare the tree with a pinned historical commit. CI checks out
 * full history (`fetch-depth: 0`), so those commits are always present there;
 * a shallow clone has none of them.
 *
 * Returns the pinned SHAs that are not in the local object store. Under
 * `CI=true` a missing commit throws, so a CI checkout that loses history fails
 * instead of quietly dropping the proof. Elsewhere the caller decides how to
 * report the gap (skip with the returned list, or fall back to a fixture).
 *
 * @param {readonly string[]} shas full 40-hex commit SHAs
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {string[]} the SHAs that are absent locally
 */
export function missingPinnedCommits(shas, { cwd = process.cwd(), env = process.env } = {}) {
  const missing = [];
  for (const sha of shas) {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`pinned commit is not 40 hex characters: ${sha}`);
    try {
      execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd, stdio: "ignore" });
    } catch {
      missing.push(sha);
    }
  }
  if (missing.length > 0 && env.CI === "true") {
    throw new Error(
      `pinned commit(s) ${missing.join(", ")} are missing from this CI checkout; ` +
        "the job must check out full history (actions/checkout fetch-depth: 0)",
    );
  }
  return missing;
}

/**
 * Same contract for proofs that walk history rather than a pinned commit:
 * true in a full clone, throws in a shallow CI checkout, false otherwise.
 *
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function hasFullHistory({ cwd = process.cwd(), env = process.env } = {}) {
  const shallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd, encoding: "utf8" }).trim() === "true";
  if (shallow && env.CI === "true") {
    throw new Error("this CI checkout is shallow; the job must check out full history (actions/checkout fetch-depth: 0)");
  }
  return !shallow;
}

/**
 * node:test wrapper: skip the running test with the missing SHAs as the
 * reason (outside CI only) and return false, or return true when every pinned
 * commit is present.
 *
 * @param {{ skip(message?: string): void }} t node:test context
 * @param {readonly string[]} shas
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function requirePinnedCommits(t, shas, options) {
  const missing = missingPinnedCommits(shas, options);
  if (missing.length === 0) return true;
  t.skip(`pinned commit(s) not in this clone (shallow?): ${missing.join(", ")}`);
  return false;
}
