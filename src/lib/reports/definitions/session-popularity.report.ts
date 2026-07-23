/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 74,
  meta: {
    key: "session-popularity",
    label: "Session Popularity",
    description:
      "Session interest and room fill signals for next-year room assignment — signup counts vs. capacity when available.",
    category: "Program",
    columns: [
      { key: "session", label: "Session" },
      { key: "track", label: "Track" },
      { key: "room", label: "Room" },
      { key: "startTime", label: "Start" },
      { key: "sessionType", label: "Type" },
      { key: "capacity", label: "Capacity", numeric: true },
      { key: "signedUp", label: "Signed up", numeric: true },
      { key: "waitlisted", label: "Waitlisted", numeric: true },
      { key: "cancelled", label: "Cancelled", numeric: true },
      { key: "interest", label: "Interest (signed+wait)", numeric: true },
      { key: "fillRate", label: "Fill rate" },
      { key: "overCapacity", label: "Over capacity?" },
      { key: "published", label: "Published" },
    ],
    filters: [
      { key: "published", label: "Published?", options: YES_NO },
      {
        key: "overCapacity",
        label: "Over capacity?",
        options: YES_NO,
      },
    ],
    note:
      "Data sources: SessionSignup counts (SIGNED_UP / WAITLISTED / CANCELLED) from #138. Capacity = Session.capacityOverride, else Room.capacity. Agenda stars / personal-agenda interest are not wired yet — when those ship, this report should add a star column. Live attendance scan counts are not modeled; fill rate is interest vs. capacity only.",
  },
};

export default registration;
