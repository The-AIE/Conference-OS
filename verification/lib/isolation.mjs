/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createServer } from "node:net";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Ports that belong to shared local services, not an owned kit run. */
export const SHARED_PORTS = new Set([80, 443, 3000, 3111, 5432, 5433, 6379, 8080, 8443]);

const OWNER_RE = /^[a-z0-9][a-z0-9._:-]{0,80}$/;
const RUN_RE = /^[a-z0-9][a-z0-9._:-]{0,80}$/;

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isOwnerId(value) {
  return typeof value === "string" && OWNER_RE.test(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isRunId(value) {
  return typeof value === "string" && RUN_RE.test(value);
}

/**
 * Resolve a path through existing ancestors. Symlinks are followed so an
 * alias of a shared root cannot pass a lexical check. `..`, a broken link,
 * and a missing intermediate parent fail closed. The final component may be
 * absent when its parent already exists.
 *
 * @param {string} input
 * @returns {{ ok: true, path: string } | { ok: false, code: string }}
 */
export function resolveStrict(input) {
  if (typeof input !== "string" || !input.trim()) return { ok: false, code: "ambiguous" };
  if (input.split(/[\\/]/).includes("..")) return { ok: false, code: "traversal" };
  const absolute = path.resolve(input);
  const root = path.parse(absolute).root;
  const parts = absolute.slice(root.length).split(path.sep).filter(Boolean);
  let cursor = root;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === "." || part === "..") return { ok: false, code: "traversal" };
    const next = path.join(cursor, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") {
        return { ok: false, code: "ambiguous" };
      }
      if (index !== parts.length - 1) return { ok: false, code: "nonexistent-parent" };
      return { ok: true, path: next };
    }
    if (stat.isSymbolicLink()) {
      let real;
      try {
        real = realpathSync(next);
      } catch {
        return { ok: false, code: "ambiguous" };
      }
      const rest = parts.slice(index + 1);
      if (rest.length === 0) return { ok: true, path: real };
      return resolveStrict(path.join(real, ...rest));
    }
    cursor = next;
  }
  try {
    return { ok: true, path: realpathSync(cursor) };
  } catch {
    return { ok: false, code: "ambiguous" };
  }
}

/**
 * @param {string} stateRoot
 * @param {string} repoRoot
 * @returns {string | null} error code, or null when the root is exclusive enough
 */
export function stateRootProblem(stateRoot, repoRoot) {
  const resolved = resolveStrict(stateRoot);
  const repo = resolveStrict(repoRoot);
  if (!resolved.ok || !repo.ok) return "missing-isolation";
  const unsafe = new Set();
  for (const entry of [
    path.parse(resolved.path).root,
    os.homedir(),
    os.tmpdir(),
    "/tmp",
    "/var/tmp",
    "/private/tmp",
    repo.path,
    path.join(repo.path, ".next"),
    path.join(repo.path, "node_modules"),
  ]) {
    const strict = resolveStrict(entry);
    unsafe.add(strict.ok ? strict.path : path.resolve(entry));
  }
  if (unsafe.has(resolved.path)) return "missing-isolation";
  return null;
}

/**
 * @param {number} port
 * @returns {boolean}
 */
export function isIsolatedPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && !SHARED_PORTS.has(port);
}

/**
 * @param {number} [attempts]
 * @returns {Promise<number>}
 */
export function allocatePort(attempts = 20) {
  return new Promise((resolve, reject) => {
    const tryOnce = (left) => {
      if (left <= 0) {
        reject(Object.assign(new Error("port-exhausted"), { code: "missing-isolation" }));
        return;
      }
      const candidate = 20000 + Math.floor(Math.random() * 30000);
      if (!isIsolatedPort(candidate)) {
        tryOnce(left - 1);
        return;
      }
      const server = createServer();
      server.once("error", () => {
        server.close();
        tryOnce(left - 1);
      });
      server.listen(candidate, "127.0.0.1", () => {
        const address = server.address();
        const port = address && typeof address === "object" ? address.port : candidate;
        server.close(() => resolve(port));
      });
    };
    tryOnce(attempts);
  });
}

/**
 * @param {string} parent
 * @param {string} target
 * @returns {boolean}
 */
export function isInside(parent, target) {
  const root = resolveStrict(parent);
  const child = resolveStrict(target);
  if (!root.ok || !child.ok) return false;
  const relative = path.relative(root.path, child.path);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * @param {string} stateRoot
 * @param {string} exceptRunDir
 * @param {number} port
 * @returns {boolean}
 */
export function portOwnedElsewhere(stateRoot, exceptRunDir, port) {
  let owners;
  try {
    owners = readdirSync(stateRoot, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const owner of owners) {
    if (!owner.isDirectory()) continue;
    const ownerDir = path.join(stateRoot, owner.name);
    let runs;
    try {
      runs = readdirSync(ownerDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const run of runs) {
      if (!run.isDirectory()) continue;
      const runDir = path.join(ownerDir, run.name);
      if (path.resolve(runDir) === path.resolve(exceptRunDir)) continue;
      try {
        const manifest = JSON.parse(readFileSync(path.join(runDir, "manifest.json"), "utf8"));
        if (manifest && manifest.port === port) return true;
      } catch {
        // A run without a manifest is not a port claim.
      }
    }
  }
  return false;
}
