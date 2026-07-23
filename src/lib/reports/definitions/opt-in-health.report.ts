/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 150,
  meta: {
    key: "opt-in-health",
    label: "Opt-in Health",
    description:
      "Share of event attendees reachable per channel × preference category (email/SMS × transactional, marketing, event updates, community). Answers whether SMS is viable for event-day logistics.",
    category: "Communications",
    columns: [
      { key: "channel", label: "Channel" },
      { key: "category", label: "Category" },
      { key: "attendees", label: "Attendees", numeric: true },
      { key: "withContact", label: "With contact path", numeric: true },
      { key: "reachable", label: "Reachable (opted in)", numeric: true },
      { key: "optedOut", label: "Opted out / STOP", numeric: true },
      { key: "missingContact", label: "Missing contact", numeric: true },
      { key: "optInRate", label: "Opt-in rate", numeric: true },
      { key: "optOutRate", label: "Opt-out / STOP rate", numeric: true },
      { key: "bounceRate", label: "Bounce rate", numeric: true },
      { key: "explicitPrefs", label: "Explicit prefs", numeric: true },
      { key: "defaulting", label: "Defaulting (no row)", numeric: true },
    ],
    filters: [
      {
        key: "channel",
        label: "Channel",
        options: [
          { value: "email", label: "Email" },
          { value: "sms", label: "SMS" },
        ],
      },
      {
        key: "category",
        label: "Category",
        options: [
          { value: "transactional", label: "Transactional" },
          { value: "marketing", label: "Marketing" },
          { value: "event_updates", label: "Event updates" },
          { value: "community", label: "Community" },
        ],
      },
    ],
    note:
      "Aggregates only — no contact-level rows. Missing CommPreference rows default to opted-in (SMS still needs a phone + registration smsConsent). Transactional is always allowed. Bounce rate is channel-level from BroadcastRecipient history for this event. Use event_updates × SMS to judge event-day logistics viability.",
  },
};

export default registration;
