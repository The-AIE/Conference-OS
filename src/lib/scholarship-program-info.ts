/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Per-event scholarship program details shown in the public
 * /events/{slug}/scholarships page description: the program's rules and a
 * link to the organizer's own page about it. Events without an entry keep
 * the generic description.
 */
export interface ScholarshipProgramInfo {
  /** Program name used in the link text, e.g. "Ada Lovelace Scholarship". */
  name: string;
  /** The organizer's page describing the program. */
  url: string;
  /** Plain-text program rules shown in the page description. */
  terms: string;
  /**
   * When applicants hear back, as one plain-text sentence. Shown in the
   * page FAQ, on the confirmation page and in the confirmation email.
   * This is program copy on the event entry below, not page text.
   */
  decisionTiming: string;
}

const SCHOLARSHIP_PROGRAMS: Readonly<Record<string, ScholarshipProgramInfo>> = {
  'all-things-ai-2027': {
    name: 'Ada Lovelace Scholarship',
    url: 'https://allthingsai.org/ai-scholarships#ada-lovelace-scholarship',
    terms:
      'Every recipient gets a full-price conference ticket with the same access as a paid attendee. Scholarships do not include travel, lodging or transportation assistance. North Carolina applicants are awarded first, then out-of-state applicants based on need.',
    decisionTiming:
      "We'll make the awards in 2027, most likely in early March, and we'll email you with our decision.",
  },
};

/**
 * Events without a program entry make no promise about response time:
 * organizers often award seats in one batch closer to the event.
 */
export const DEFAULT_SCHOLARSHIP_DECISION_TIMING =
  "We'll email you when we've made a decision.";

export function scholarshipProgramInfo(
  eventSlug: string,
): ScholarshipProgramInfo | null {
  return Object.hasOwn(SCHOLARSHIP_PROGRAMS, eventSlug)
    ? SCHOLARSHIP_PROGRAMS[eventSlug]
    : null;
}

/** The decision-timing sentence for an event, with the neutral default. */
export function scholarshipDecisionTiming(eventSlug: string): string {
  return (
    scholarshipProgramInfo(eventSlug)?.decisionTiming ??
    DEFAULT_SCHOLARSHIP_DECISION_TIMING
  );
}
