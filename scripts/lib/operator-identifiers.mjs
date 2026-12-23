/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { resolveOperatorIdentifiers } from "./operator-identifiers-guard.mjs";
export { resolveOperatorIdentifiers, lazyOperatorIdentifiers } from "./operator-identifiers-guard.mjs";

/** @param {string | URL} [mapPath] */
export function loadInstallMap(mapPath = new URL("../../config/install-database-map.json", import.meta.url)) {
  const raw = resolveOperatorIdentifiers(JSON.parse(readFileSync(mapPath, "utf8")));
  if (!raw?.installs || typeof raw.installs !== "object" || Array.isArray(raw.installs)) throw new Error("Install map missing installs object");
  return raw;
}
