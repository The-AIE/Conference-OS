/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
const registration: ReportRegistration = {
  order: 130,
  meta: {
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
};

export default registration;
