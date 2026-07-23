/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
const registration: ReportRegistration = {
  order: 100,
  meta: {
    key: "headcount",
    label: "Headcount",
    description:
      "Registered vs. checked-in totals for every class, including vendor and virtual tickets. The accurate on-site headcount.",
    category: "Operations",
    columns: [
      { key: "class", label: "Class / Ticket" },
      { key: "kind", label: "Kind" },
      { key: "registered", label: "Registered", numeric: true },
      { key: "checkedIn", label: "Checked In", numeric: true },
      { key: "notCheckedIn", label: "Not Checked In", numeric: true },
      { key: "checkInRate", label: "Check-in Rate", numeric: true },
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
    note: "Registered counts every non-cancelled registration; checked-in counts anyone with a check-in time. Vendors are included so headcounts are accurate.",
  },
};

export default registration;
