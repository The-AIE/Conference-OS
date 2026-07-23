/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
const registration: ReportRegistration = {
  order: 50,
  meta: {
    key: "invoices",
    label: "Corporate Invoices",
    description: "Outstanding and paid corporate registration invoices.",
    category: "Payments",
    columns: [
      { key: "invoice", label: "Invoice" },
      { key: "company", label: "Company" },
      { key: "contact", label: "Billing Contact" },
      { key: "email", label: "Billing Email" },
      { key: "purchaseOrder", label: "PO Number" },
      { key: "amount", label: "Amount", numeric: true },
      { key: "status", label: "Status" },
      { key: "issuedAt", label: "Issued" },
      { key: "dueAt", label: "Due" },
      { key: "paidAt", label: "Paid" },
    ],
    filters: [{
      key: "status",
      label: "Status",
      options: [
        { value: "OUTSTANDING", label: "Outstanding" },
        { value: "PAID", label: "Paid" },
        { value: "VOID", label: "Void" },
      ],
    }],
    containsPersonalData: true,
  },
};

export default registration;
