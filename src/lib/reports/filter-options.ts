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
 * Optional SavedSegment filter for attendee-scoped reports (#474).
 * Options are event-scoped and injected by the report library UI; the server
 * resolves the segment by id + eventId and never trusts client-supplied where.
 */
export const SAVED_SEGMENT_FILTER: ReportFilter = {
  key: "savedSegmentId",
  label: "Saved segment",
  type: "segment",
};
