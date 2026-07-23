/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 120,
  meta: {
    key: "expenses",
    label: "Budget & Expenses",
    description:
      "Every expense line item with budget vs actual, paid status, and per-category subtotals from the Budget tab.",
    category: "Payments",
    columns: [
      { key: "category", label: "Category" },
      { key: "description", label: "Description" },
      { key: "vendor", label: "Vendor" },
      { key: "budgeted", label: "Budgeted" },
      { key: "actual", label: "Actual" },
      { key: "variance", label: "Variance" },
      { key: "paid", label: "Paid" },
      { key: "date", label: "Date" },
      { key: "notes", label: "Notes" },
    ],
    filters: [{ key: "paid", label: "Paid?", options: YES_NO }],
    note: "Variance is actual minus budgeted for lines with an actual recorded. Subtotal and total rows are included for spreadsheet use.",
  },
};

export default registration;
