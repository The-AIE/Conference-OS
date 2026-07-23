/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";
import { YES_NO } from "../filter-options";

const registration: ReportRegistration = {
  // After speakers (70).
  order: 72,
  meta: {
    key: "speaker-readiness",
    label: "Speaker Readiness",
    description:
      "Two-weeks-out checklist per accepted speaker: confirmation, bio, photo, slides, and AV needs — missing fields show as gaps, not empty cells.",
    category: "Program",
    columns: [
      { key: "speaker", label: "Speaker" },
      { key: "email", label: "Email" },
      { key: "talkTitle", label: "Talk" },
      { key: "track", label: "Track" },
      { key: "status", label: "Status" },
      { key: "confirmed", label: "Confirmed" },
      { key: "bio", label: "Bio" },
      { key: "photo", label: "Photo" },
      { key: "slides", label: "Slides" },
      { key: "avNeeds", label: "AV needs" },
      { key: "gaps", label: "Gaps" },
      { key: "ready", label: "Ready?" },
      { key: "gapCount", label: "Gap count", numeric: true },
    ],
    filters: [
      {
        key: "ready",
        label: "Ready?",
        options: YES_NO,
      },
      {
        key: "status",
        label: "Status",
        options: [
          { value: "ACCEPTED", label: "Accepted" },
          { value: "CONFIRMED", label: "Confirmed" },
          { value: "NO_SHOW", label: "No-show" },
        ],
      },
    ],
    note:
      "Scope is CfpSubmission rows in ACCEPTED, CONFIRMED, or NO_SHOW. Confirmed = status CONFIRMED. Bio/photo/slides/AV come from the CFP record (slides also accept Session.slidesUrl). Gaps list every missing checklist item.",
    containsPersonalData: true,
  },
};

export default registration;
