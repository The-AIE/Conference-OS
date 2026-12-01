/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Classify whether `metaUrl` is the process entry point, correct even when
 * argv[1] reaches it through a symlinked path or a symlinked parent directory.
 * Realpaths BOTH sides: path.resolve does not resolve symlinks, and relying on
 * import.meta.url already being physical is false under --preserve-symlinks-main.
 *
 * An entry path that cannot be resolved is `unknown`, not `imported`. Callers
 * with fail-closed entry-point behavior can then refuse instead of silently
 * skipping their work.
 *
 * @param {string} metaUrl `import.meta.url` of the calling module
 * @returns {"main" | "imported" | "unknown"}
 */
export function getMainModuleStatus(metaUrl) {
  const argv1 = process.argv[1];
  if (!argv1) return "imported";
  let modulePath;
  try {
    modulePath = fileURLToPath(metaUrl);
  } catch {
    return "unknown";
  }
  const entryPath = path.resolve(argv1);
  let selfPath;
  try {
    selfPath = fs.realpathSync(modulePath);
  } catch {
    return "unknown";
  }
  try {
    if (fs.realpathSync(entryPath) === selfPath) return "main";
    return entryPath === modulePath ? "unknown" : "imported";
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return "unknown";
    throw err; // NARROW: anything else must be loud
  }
}

/**
 * @param {string} metaUrl `import.meta.url` of the calling module
 * @returns {boolean}
 */
export function isMainModule(metaUrl) {
  return getMainModuleStatus(metaUrl) === "main";
}
