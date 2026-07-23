/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 66,
  meta: {
    key: "sponsor-benefit-fulfillment",
    label: "Sponsor Benefit Fulfillment",
    description:
      "Benefits promised by tier (and add-on grants) vs. delivered — pre-event checklist of whether we held up our end.",
    category: "Sponsors",
    columns: [
      { key: "company", label: "Company" },
      { key: "tier", label: "Tier" },
      { key: "benefit", label: "Benefit" },
      { key: "quantity", label: "Qty", numeric: true },
      { key: "source", label: "Source" },
      { key: "delivered", label: "Delivered?" },
      { key: "completedAt", label: "Completed" },
      { key: "notes", label: "Notes" },
      { key: "contactName", label: "Contact" },
      { key: "contactEmail", label: "Contact Email" },
    ],
    filters: [{ key: "delivered", label: "Delivered?", options: YES_NO }],
    note:
      "One row per promised benefit per sponsor. Tier benefits come from SponsorBenefit on the sponsor’s tier; add-on-granted benefits (alsoGrantedByAddOnIds) appear when the sponsor purchased that add-on. Delivered maps to SponsorBenefitStatus.completed.",
    containsPersonalData: true,
  },
};

export default registration;
