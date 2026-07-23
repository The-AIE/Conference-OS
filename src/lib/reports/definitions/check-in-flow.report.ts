/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  // Between headcount (100) / no-shows (105) and vendors (110).
  order: 107,
  meta: {
    key: "check-in-flow",
    label: "Check-In Flow",
    description:
      "Scan/check-in volume per 15-minute bucket on event day(s). Staff the desk by peak arrival windows.",
    category: "Operations",
    columns: [
      { key: "day", label: "Day" },
      { key: "bucket", label: "Time Bucket" },
      { key: "checkIns", label: "Check-Ins", numeric: true },
      { key: "cumulative", label: "Cumulative", numeric: true },
    ],
    filters: [{ key: "day", label: "Event day", type: "date" }],
    note: "Buckets use the event timezone from the report context. Only registrations with a check-in timestamp are counted. Filter by day (YYYY-MM-DD) for multi-day events.",
  },
};

export default registration;
