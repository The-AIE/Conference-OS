/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReportFilter } from "./types";

/** Shared Yes/No select options for report filters (client-safe). */
export const YES_NO = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

/**
 * Offer event-scoped SavedSegment options for attendee reports, then resolve the selected ID with
 * the event on the server rather than trusting a client-supplied filter.
 */
export const SAVED_SEGMENT_FILTER: ReportFilter = {
  key: "savedSegmentId",
  label: "Saved segment",
  type: "segment",
};
