/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReportRegistration } from "../definition";
import { SAVED_SEGMENT_FILTER } from "../filter-options";

const registration: ReportRegistration = {
  order: 40,
  meta: {
    key: "registration-answers",
    label: "Registration Answers",
    description: "Custom registration question answers with attendee and ticket context.",
    category: "Registration",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "question", label: "Question" },
      { key: "answer", label: "Answer" },
      { key: "answeredAt", label: "Answered" },
    ],
    filters: [SAVED_SEGMENT_FILTER],
    containsPersonalData: true,
  },
};

export default registration;
