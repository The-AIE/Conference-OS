/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 60,
  meta: {
    key: "sponsors",
    label: "Sponsors",
    description:
      "Committed sponsors with tier, value, payment status, booth, and contact.",
    category: "Sponsors",
    columns: [
      { key: "company", label: "Company" },
      { key: "tier", label: "Tier" },
      { key: "value", label: "Value", numeric: true },
      { key: "paid", label: "Paid" },
      { key: "booth", label: "Booth" },
      { key: "contactName", label: "Contact" },
      { key: "contactEmail", label: "Contact Email" },
      { key: "contactPhone", label: "Contact Phone" },
      { key: "website", label: "Website" },
    ],
    filters: [{ key: "paid", label: "Paid?", options: YES_NO }],
    containsPersonalData: true,
  },
};

export default registration;
