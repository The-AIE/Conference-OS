/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 21,
  meta: {
    key: "revenue-realization",
    label: "Revenue Realization",
    description:
      "Inventory vs. committed pipeline: per ticket type and sponsor tier — capacity, sold/committed, potential vs. committed revenue, and % realized.",
    category: "Payments",
    columns: [
      { key: "stream", label: "Stream" },
      { key: "name", label: "Type / Tier" },
      { key: "capacity", label: "Capacity", numeric: true },
      { key: "sold", label: "Sold / Committed", numeric: true },
      { key: "remaining", label: "Remaining", numeric: true },
      { key: "price", label: "List price", numeric: true },
      { key: "potential", label: "Potential", numeric: true },
      { key: "committed", label: "Committed", numeric: true },
      { key: "percentRealized", label: "% Realized", numeric: true },
      { key: "collected", label: "Collected", numeric: true },
    ],
    filters: [
      {
        key: "stream",
        label: "Stream",
        options: [
          { value: "Ticket", label: "Tickets" },
          { value: "Sponsor", label: "Sponsors" },
        ],
      },
    ],
    note:
      "Ticket sold counts match Ticket Sales (CONFIRMED/CHECKED_IN, sponsor comps excluded). Ticket committed revenue is face value (list price × sold), not Stripe receipts. Sponsor capacity uses maxSponsors; committed slots are EventSponsor signups on that tier. Collected is Stripe/invoice paid totals where available (tickets) plus paid tier value (sponsors). Potential is capacity × list price when capacity is known.",
  },
};

export default registration;
