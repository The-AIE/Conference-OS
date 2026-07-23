/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 105,
  meta: {
    key: "no-shows",
    label: "No-Shows",
    description:
      "Registered but never checked in, by ticket class. Useful for next-year overbooking and F&B counts.",
    category: "Operations",
    columns: [
      { key: "class", label: "Class / Ticket" },
      { key: "kind", label: "Kind" },
      { key: "registered", label: "Registered", numeric: true },
      { key: "noShows", label: "No-Shows", numeric: true },
      { key: "noShowRate", label: "No-Show Rate", numeric: true },
    ],
    filters: [
      {
        key: "kind",
        label: "Kind",
        options: [
          { value: "Attendee", label: "Attendee" },
          { value: "Vendor", label: "Vendor" },
          { value: "Virtual", label: "Virtual" },
        ],
      },
    ],
    note: "Counts non-cancelled registrations with no check-in time, matching headcount status semantics (excludes CANCELLED). Checked-in is any registration with checkInAt set.",
  },
};

export default registration;
