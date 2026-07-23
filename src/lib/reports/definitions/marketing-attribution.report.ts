/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
const registration: ReportRegistration = {
  order: 30,
  meta: {
    key: "marketing-attribution",
    label: "Marketing Attribution",
    description:
      "Sold registrations and recorded ticket revenue by UTM source, medium, and campaign.",
    category: "Marketing",
    columns: [
      { key: "touch", label: "Attribution Model" },
      { key: "source", label: "Source" },
      { key: "medium", label: "Medium" },
      { key: "campaign", label: "Campaign" },
      { key: "registrations", label: "Registrations", numeric: true },
      { key: "revenue", label: "Revenue", numeric: true },
      { key: "averageRevenue", label: "Revenue / Registration", numeric: true },
    ],
    filters: [
      {
        key: "touch",
        label: "Attribution model",
        defaultValue: "First touch",
        omitAllOption: true,
        options: [
          { value: "First touch", label: "First touch" },
          { value: "Last touch", label: "Last touch" },
        ],
      },
      { key: "from", label: "Registered from", type: "date" },
      { key: "to", label: "Registered through", type: "date" },
    ],
    note:
      "Revenue includes paid Stripe registrations and paid invoices at their recorded discounted or per-seat price. Free, scholarship, and unverified manual registrations contribute $0. Refunds, fees, and tax are not subtracted because they are not stored on registrations.",
  },
};

export default registration;
