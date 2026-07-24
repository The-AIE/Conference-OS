/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 22,
  meta: {
    key: "revenue-summary",
    label: "Revenue Summary",
    description:
      "P&L-style ticket revenue rollup: gross by type, discount forgone, refunds, comps/scholarships, and net collected.",
    category: "Payments",
    columns: [
      { key: "section", label: "Section" },
      { key: "label", label: "Label" },
      { key: "count", label: "Count", numeric: true },
      { key: "faceValue", label: "Face value", numeric: true },
      { key: "collected", label: "Stripe / collected", numeric: true },
      { key: "forgone", label: "Forgone", numeric: true },
      { key: "detail", label: "Detail" },
    ],
    filters: [
      {
        key: "section",
        label: "Section",
        options: [
          { value: "Gross", label: "Gross by ticket type" },
          { value: "Discount", label: "Discount codes" },
          { value: "Refund", label: "Refunds" },
          { value: "Comp", label: "Comps / scholarships" },
          { value: "Net", label: "Net" },
        ],
      },
    ],
    note:
      "Face value is list price × sold (CONFIRMED/CHECKED_IN, sponsor comps excluded) — same honesty as Ticket Sales. Stripe / collected uses immutable paidAmountCents for paid singles, paid group-order totals, and paid corporate invoices. Discount forgone is a lower-bound estimate from recorded paid amounts and code percent/amount (see discount admin). Refunds approximate CANCELLED registrations that previously recorded a Stripe payment (no dedicated refund ledger). Net = collected − refund proxy.",
  },
};

export default registration;
