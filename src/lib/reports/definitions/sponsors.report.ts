/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
