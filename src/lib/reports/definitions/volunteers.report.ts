/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReportRegistration } from "../definition";
import { SAVED_SEGMENT_FILTER, YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 90,
  meta: {
    key: "volunteers",
    label: "Volunteers & Staff",
    description:
      "Volunteer and staff roster derived from comped and volunteer/staff ticket types.",
    category: "Volunteers",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "organization", label: "Organization" },
      { key: "role", label: "Role / Ticket" },
      { key: "status", label: "Status" },
      { key: "checkedIn", label: "Checked In" },
      { key: "checkInAt", label: "Check-in Time" },
    ],
    filters: [
      { key: "checkedIn", label: "Checked in?", options: YES_NO },
      SAVED_SEGMENT_FILTER,
    ],
    note: "Volunteers/staff are identified by comped tickets or ticket names matching volunteer, staff, crew, organizer, or team. Create a 'Volunteer' or 'Staff' ticket type to populate this cleanly.",
    containsPersonalData: true,
  },
};

export default registration;
