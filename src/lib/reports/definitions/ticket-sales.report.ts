/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
const registration: ReportRegistration = {
  order: 20,
  meta: {
    key: "ticket-sales",
    label: "Ticket Sales",
    description:
      "Confirmed registrations and gross face value by ticket type.",
    category: "Registration",
    columns: [
      { key: "ticketType", label: "Ticket Type" },
      { key: "price", label: "Price", numeric: true },
      { key: "sold", label: "Sold", numeric: true },
      { key: "quantity", label: "Quantity", numeric: true },
      { key: "remaining", label: "Remaining", numeric: true },
      { key: "percentSold", label: "% Sold", numeric: true },
      { key: "grossFaceValue", label: "Gross Face Value", numeric: true },
    ],
    filters: [],
    note: "Gross face value is ticket list price multiplied by confirmed/checked-in registrations. It does not represent Stripe receipts and does not account for discounts, refunds, fees, or tax.",
  },
};

export default registration;
