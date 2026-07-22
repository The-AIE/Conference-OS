/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Client-safe catalog of every predefined report: labels, columns, and the
 * filters the custom report writer can offer. This file imports NO server
 * code, so both the builder UI and the server providers share one source of
 * truth for column keys (filters reference column keys directly).
 */

import type { ReportMeta } from "./types";

const YES_NO = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

export const REPORT_CATALOG: ReportMeta[] = [
  {
    key: "attendees",
    label: "Attendees",
    description:
      "Every registration with contact details, ticket type, status, and check-in.",
    category: "Registration",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "organization", label: "Organization" },
      { key: "jobTitle", label: "Job Title" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "status", label: "Status" },
      { key: "checkedIn", label: "Checked In" },
      { key: "checkInAt", label: "Check-in Time" },
      { key: "registeredAt", label: "Registered" },
    ],
    filters: [
      {
        key: "status",
        label: "Status",
        options: [
          { value: "CONFIRMED", label: "Confirmed" },
          { value: "PENDING", label: "Pending" },
          { value: "CHECKED_IN", label: "Checked in" },
          { value: "CANCELLED", label: "Cancelled" },
        ],
      },
      { key: "checkedIn", label: "Checked in?", options: YES_NO },
    ],
    containsPersonalData: true,
  },
  {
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
  {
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
  {
    key: "registration-answers",
    label: "Registration Answers",
    description: "Custom registration question answers with attendee and ticket context.",
    category: "Registration",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "question", label: "Question" },
      { key: "answer", label: "Answer" },
      { key: "answeredAt", label: "Answered" },
    ],
    filters: [],
    containsPersonalData: true,
  },
  {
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
  {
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
  {
    key: "speakers",
    label: "Speakers",
    description:
      "Confirmed and scheduled speakers with their sessions, track, room, and contact.",
    category: "Program",
    columns: [
      { key: "speaker", label: "Speaker" },
      { key: "email", label: "Email" },
      { key: "title", label: "Title" },
      { key: "company", label: "Company" },
      { key: "session", label: "Session" },
      { key: "track", label: "Track" },
      { key: "room", label: "Room" },
      { key: "startTime", label: "Start" },
      { key: "status", label: "Status" },
      { key: "published", label: "Published" },
    ],
    filters: [{ key: "published", label: "Published?", options: YES_NO }],
    containsPersonalData: true,
  },
  {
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
  {
    key: "volunteers",
    label: "Volunteers & Staff",
    description:
      "Volunteer and staff roster derived from comped and volunteer/staff ticket types.",
    category: "Volunteers",
    columns: [
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "organization", label: "Organization" },
      { key: "role", label: "Role / Ticket" },
      { key: "status", label: "Status" },
      { key: "checkedIn", label: "Checked In" },
      { key: "checkInAt", label: "Check-in Time" },
    ],
    filters: [{ key: "checkedIn", label: "Checked in?", options: YES_NO }],
    note: "Volunteers/staff are identified by comped tickets or ticket names matching volunteer, staff, crew, organizer, or team. Create a 'Volunteer' or 'Staff' ticket type to populate this cleanly.",
    containsPersonalData: true,
  },
  {
    key: "headcount",
    label: "Headcount",
    description:
      "Registered vs. checked-in totals for every class, including vendor and virtual tickets. The accurate on-site headcount.",
    category: "Operations",
    columns: [
      { key: "class", label: "Class / Ticket" },
      { key: "kind", label: "Kind" },
      { key: "registered", label: "Registered", numeric: true },
      { key: "checkedIn", label: "Checked In", numeric: true },
      { key: "notCheckedIn", label: "Not Checked In", numeric: true },
      { key: "checkInRate", label: "Check-in Rate", numeric: true },
    ],
    filters: [
      {
        key: "kind",
        label: "Kind",
        options: [
          { value: "Attendee", label: "Attendee" },
          { value: "Vendor", label: "Vendor" },
          { value: "Virtual", label: "Virtual" },
        ],
      },
    ],
    note: "Registered counts every non-cancelled registration; checked-in counts anyone with a check-in time. Vendors are included so headcounts are accurate.",
  },
  {
    key: "vendors",
    label: "Vendors",
    description:
      "Vendor and exhibitor roster from vendor-class tickets, with company, contact, and check-in status.",
    category: "Vendors",
    columns: [
      { key: "company", label: "Company" },
      { key: "firstName", label: "First Name" },
      { key: "lastName", label: "Last Name" },
      { key: "email", label: "Email" },
      { key: "phone", label: "Phone" },
      { key: "jobTitle", label: "Job Title" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "status", label: "Status" },
      { key: "checkedIn", label: "Checked In" },
      { key: "checkInAt", label: "Check-in Time" },
    ],
    filters: [{ key: "checkedIn", label: "Checked in?", options: YES_NO }],
    note: "Populated from ticket types flagged as Vendor / Exhibitor in the Tickets tab.",
    containsPersonalData: true,
  },
  {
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
  {
    key: "sponsor-comps",
    label: "Sponsor Complimentary Passes",
    description:
      "Comp tickets allocated to sponsors via claim links — distinct from paid registrations. Claimed comps occupy inventory but contribute $0 face revenue.",
    category: "Sponsors",
    columns: [
      { key: "company", label: "Sponsor" },
      { key: "tier", label: "Tier" },
      { key: "status", label: "Comp Status" },
      { key: "ticketType", label: "Ticket Type" },
      { key: "attendeeName", label: "Attendee" },
      { key: "claimedByEmail", label: "Email" },
      { key: "registrationStatus", label: "Registration Status" },
      { key: "paidAmount", label: "Paid Amount" },
      { key: "isPaid", label: "Paid?" },
      { key: "checkedIn", label: "Checked In" },
      { key: "expiresAt", label: "Link Expires" },
      { key: "allocatedAt", label: "Allocated" },
    ],
    filters: [
      {
        key: "status",
        label: "Comp status",
        options: [
          { value: "ALLOCATED", label: "Allocated" },
          { value: "SENT", label: "Sent" },
          { value: "CLAIMED", label: "Claimed" },
          { value: "REVOKED", label: "Revoked" },
        ],
      },
    ],
    note: "Claimed rows link to real Registrations with paidAmountCents 0. Ticket Sales excludes these from paid sold counts.",
    containsPersonalData: true,
  },
];

export function getReportMeta(key: string): ReportMeta | undefined {
  return REPORT_CATALOG.find((r) => r.key === key);
}
