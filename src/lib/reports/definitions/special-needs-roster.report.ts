/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  // After vendors (110), before expenses (120).
  order: 115,
  meta: {
    key: "special-needs-roster",
    label: "Special Needs Roster",
    description:
      "Dietary, accessibility, and t-shirt size answers from registration custom questions. Aggregate counts for catering/AV; detail rows include attendee contact.",
    category: "Operations",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "category", label: "Category" },
      { key: "question", label: "Question" },
      { key: "answer", label: "Answer" },
    ],
    filters: [
      {
        key: "category",
        label: "Category",
        options: [
          { value: "Dietary", label: "Dietary" },
          { value: "Accessibility", label: "Accessibility" },
          { value: "T-shirt", label: "T-shirt" },
        ],
      },
    ],
    note: "Matches registration question labels that look like dietary, accessibility/ADA, or t-shirt size fields. Cancelled registrations are excluded. Export only for legitimate operational use.",
    containsPersonalData: true,
  },
};

export default registration;
