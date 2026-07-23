/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
const registration: ReportRegistration = {
  order: 80,
  meta: {
    key: "scholarships",
    label: "Scholarships",
    description:
      "Scholarship applications with category, status, and applicant details.",
    category: "Scholarships",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "organization", label: "Organization" },
      { key: "category", label: "Category" },
      { key: "status", label: "Status" },
      { key: "careerSituation", label: "Career Situation" },
      { key: "appliedAt", label: "Applied" },
    ],
    containsPersonalData: true,
    filters: [
      {
        key: "status",
        label: "Status",
        options: [
          { value: "PENDING", label: "Pending" },
          { value: "APPROVED", label: "Approved" },
          { value: "DENIED", label: "Denied" },
          { value: "CODE_SENT", label: "Code sent" },
          { value: "REGISTERED", label: "Registered" },
        ],
      },
      {
        key: "category",
        label: "Category",
        options: [
          { value: "UNDERREPRESENTED_IN_TECH", label: "Underrepresented in tech" },
          { value: "VETERAN", label: "Veteran" },
          { value: "MILITARY_FAMILY", label: "Military family" },
          { value: "STUDENT", label: "Student" },
          { value: "CAREER_TRANSITION", label: "Career transition" },
          { value: "NONPROFIT_PARTNER", label: "Nonprofit partner" },
        ],
      },
    ],
  },
};

export default registration;
