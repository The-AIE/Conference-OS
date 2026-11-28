/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Define each report as a client-safe .report registration paired with a server-only .runner
 * implementation. Generated registries discover both so adding a report does not require editing
 * shared maps.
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
