/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * True when `metaUrl`'s module is the process entry point, correct even when
 * argv[1] reaches it through a symlinked path or a symlinked parent directory.
 * Realpaths BOTH sides: path.resolve does not resolve symlinks, and relying on
 * import.meta.url already being physical is false under --preserve-symlinks-main.
 *
 * @param {string} metaUrl `import.meta.url` of the calling module
 * @returns {boolean}
 */
export function isMainModule(metaUrl) {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  let selfPath;
  try {
    selfPath = fs.realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false; // own file unreadable: cannot be the entry point
  }
  try {
    return fs.realpathSync(path.resolve(argv1)) === selfPath;
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return false;
    throw err; // NARROW: anything else must be loud
  }
}
