/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 65,
  meta: {
    key: "sponsor-commitments",
    label: "Sponsor Commitments",
    description:
      "Committed vs. paid sponsorship value — tier + add-ons, balance outstanding, and aging for unpaid balances.",
    category: "Sponsors",
    columns: [
      { key: "company", label: "Company" },
      { key: "tier", label: "Tier" },
      { key: "committed", label: "Committed", numeric: true },
      { key: "paidToDate", label: "Paid to date", numeric: true },
      { key: "balance", label: "Balance outstanding", numeric: true },
      { key: "paid", label: "Fully paid?" },
      { key: "paymentDates", label: "Payment date(s)" },
      { key: "agingBucket", label: "Aging (unpaid)" },
      { key: "committedAt", label: "Committed" },
      { key: "contactName", label: "Contact" },
      { key: "contactEmail", label: "Contact Email" },
    ],
    filters: [
      { key: "paid", label: "Fully paid?", options: YES_NO },
      {
        key: "agingBucket",
        label: "Aging bucket",
        options: [
          { value: "Current", label: "Current (<30d)" },
          { value: "30", label: "30–59 days" },
          { value: "60", label: "60–89 days" },
          { value: "90+", label: "90+ days" },
          { value: "Paid", label: "Paid (no aging)" },
        ],
      },
    ],
    note:
      "Assumptions: committed = tier price + purchased add-on prices (cents). Paid to date treats EventSponsor.paid / EventSponsorAddOn.paid as all-or-nothing per line (no partial payments). No dedicated payment-date fields exist yet — payment date(s) stay blank; aging for unpaid balances uses EventSponsor.createdAt as commitment date.",
    containsPersonalData: true,
  },
};

export default registration;
