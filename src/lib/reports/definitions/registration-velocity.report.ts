/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 23,
  meta: {
    key: "registration-velocity",
    label: "Registration Velocity",
    description:
      "Registrations per week or day vs. total ticket capacity, with cumulative fill and projected sellout when the trend is meaningful.",
    category: "Registration",
    columns: [
      { key: "period", label: "Period" },
      { key: "registrations", label: "Registrations", numeric: true },
      { key: "cumulative", label: "Cumulative", numeric: true },
      { key: "capacity", label: "Capacity", numeric: true },
      { key: "remaining", label: "Remaining", numeric: true },
      { key: "percentCapacity", label: "% Capacity", numeric: true },
      { key: "projectedSellout", label: "Projected sellout" },
    ],
    filters: [
      {
        key: "granularity",
        label: "Granularity",
        options: [
          { value: "Week", label: "By week" },
          { value: "Day", label: "By day" },
        ],
        defaultValue: "Week",
        omitAllOption: true,
      },
    ],
    note:
      "Counts non-cancelled registrations (PENDING holds included once created). Capacity is the sum of TicketType.quantity for the event. Projected sellout uses linear extrapolation from average registrations per period over periods with activity; shown only when velocity is positive and capacity is not yet reached. Prior-event comparison waits on event-series (#15).",
  },
};

export default registration;
