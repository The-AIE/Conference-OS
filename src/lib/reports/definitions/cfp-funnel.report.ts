/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  // Program cluster: after sponsor-benefit (66), before speakers (70).
  order: 68,
  meta: {
    key: "cfp-funnel",
    label: "CFP Funnel",
    description:
      "Submissions → reviewed → accepted → confirmed by track, plus reviewer throughput and score distribution so organizers can spot reviewers who have not started.",
    category: "Program",
    columns: [
      { key: "view", label: "View" },
      { key: "label", label: "Track / Reviewer / Submission" },
      { key: "detail", label: "Detail" },
      { key: "total", label: "Total", numeric: true },
      { key: "submitted", label: "Submitted", numeric: true },
      { key: "reviewed", label: "Reviewed", numeric: true },
      { key: "accepted", label: "Accepted", numeric: true },
      { key: "confirmed", label: "Confirmed", numeric: true },
      { key: "declined", label: "Declined", numeric: true },
      { key: "waitlisted", label: "Waitlisted", numeric: true },
      { key: "withdrawn", label: "Withdrawn", numeric: true },
      { key: "scores", label: "Scores", numeric: true },
      { key: "avgOverall", label: "Avg overall", numeric: true },
      { key: "avgRelevance", label: "Avg relevance", numeric: true },
      { key: "avgClarity", label: "Avg clarity", numeric: true },
      { key: "avgSpeakerCred", label: "Avg speaker cred", numeric: true },
      { key: "started", label: "Started?" },
      { key: "lastScoredAt", label: "Last scored" },
    ],
    filters: [
      {
        key: "view",
        label: "View",
        defaultValue: "Funnel by track",
        omitAllOption: true,
        options: [
          { value: "Funnel by track", label: "Funnel by track" },
          { value: "Reviewer throughput", label: "Reviewer throughput" },
          { value: "Score distribution", label: "Score distribution" },
        ],
      },
    ],
    note:
      "Reviewed = submission has ≥1 CfpScore or status past SUBMITTED (UNDER_REVIEW and later). Accepted = ACCEPTED + CONFIRMED + NO_SHOW. Confirmed = CONFIRMED only. Reviewer rows include assigned CfpReviewer records even with zero scores (Started? = No).",
    containsPersonalData: true,
  },
};

export default registration;
