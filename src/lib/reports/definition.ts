/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Self-describing report registration (issue #253).
 *
 * Drop a pair under `definitions/`:
 *   - `<key>.report.ts` — default-exports a `ReportRegistration` (client-safe meta)
 *   - `<key>.runner.ts` — default-exports a `ReportRunner` (server-only)
 *
 * `scripts/gen-report-registry.mjs` aggregates both into generated barrels so
 * adding a report never edits the shared catalog or runner map.
 */

import type { ReportMeta } from "./types";

export interface ReportRegistration {
  /**
   * Sort position in the catalog, ascending. Increments of 10 leave room to
   * insert a report between two others without renumbering.
   */
  order: number;
  /** Client-safe description (labels, columns, filters). */
  meta: ReportMeta;
}
