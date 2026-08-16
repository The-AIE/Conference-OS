/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { SAVED_SEGMENT_FILTER, YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 10,
  meta: {
    key: "attendees",
    label: "Attendees",
    description:
      "Every registration with contact details, ticket type, status, and check-in.",
    category: "Registration",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "organization", label: "Organization" },
      { key: "jobTitle", label: "Job Title" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "status", label: "Status" },
      { key: "checkedIn", label: "Checked In" },
      { key: "checkInAt", label: "Check-in Time" },
      { key: "registeredAt", label: "Registered" },
    ],
    filters: [
      {
        key: "status",
        label: "Status",
        options: [
          { value: "CONFIRMED", label: "Confirmed" },
          { value: "PENDING", label: "Pending" },
          { value: "CHECKED_IN", label: "Checked in" },
          { value: "CANCELLED", label: "Cancelled" },
          { value: "DISPUTED", label: "Disputed" },
        ],
      },
      { key: "checkedIn", label: "Checked in?", options: YES_NO },
      SAVED_SEGMENT_FILTER,
    ],
    containsPersonalData: true,
  },
};

export default registration;
