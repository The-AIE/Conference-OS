/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  order: 70,
  meta: {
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
};

export default registration;
