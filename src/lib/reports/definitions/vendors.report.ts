/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { SAVED_SEGMENT_FILTER, YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 110,
  meta: {
    key: "vendors",
    label: "Vendors",
    description:
      "Vendor and exhibitor roster from vendor-class tickets, with company, contact, and check-in status.",
    category: "Vendors",
    columns: [
      { key: "company", label: "Company" },
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "phone", label: "Phone" },
      { key: "jobTitle", label: "Job Title" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "status", label: "Status" },
      { key: "checkedIn", label: "Checked In" },
      { key: "checkInAt", label: "Check-in Time" },
    ],
    filters: [
      { key: "checkedIn", label: "Checked in?", options: YES_NO },
      SAVED_SEGMENT_FILTER,
    ],
    note: "Populated from ticket types flagged as Vendor / Exhibitor in the Tickets tab.",
    containsPersonalData: true,
  },
};

export default registration;
