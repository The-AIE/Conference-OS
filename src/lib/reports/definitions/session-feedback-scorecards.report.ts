/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 76,
  meta: {
    key: "session-feedback-scorecards",
    label: "Session Feedback Scorecards",
    description:
      "Per-session attendee ratings and moderation status — average score, review volume, and highlighted feedback counts.",
    category: "Program",
    columns: [
      { key: "session", label: "Session" },
      { key: "speaker", label: "Speaker" },
      { key: "track", label: "Track" },
      { key: "room", label: "Room" },
      { key: "startTime", label: "Start" },
      { key: "reviews", label: "Reviews", numeric: true },
      { key: "avgRating", label: "Avg rating", numeric: true },
      { key: "approved", label: "Approved", numeric: true },
      { key: "pending", label: "Pending", numeric: true },
      { key: "rejected", label: "Rejected", numeric: true },
      { key: "highlighted", label: "Highlighted", numeric: true },
      { key: "minRating", label: "Min", numeric: true },
      { key: "maxRating", label: "Max", numeric: true },
    ],
    filters: [
      {
        key: "hasReviews",
        label: "Has reviews?",
        options: [
          { value: "Yes", label: "With reviews only" },
          { value: "No", label: "No reviews yet" },
        ],
      },
    ],
    note:
      "Source: SessionReview (per-talk attendee feedback). Distinct from EventReview (whole-conference) and EventTestimonial (curated social proof). Includes sessions with zero reviews so organizers can see coverage gaps.",
  },
};

export default registration;
