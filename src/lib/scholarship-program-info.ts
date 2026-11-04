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
}

const SCHOLARSHIP_PROGRAMS: Readonly<Record<string, ScholarshipProgramInfo>> = {
  'all-things-ai-2027': {
    name: 'Ada Lovelace Scholarship',
    url: 'https://allthingsai.org/ai-scholarships#ada-lovelace-scholarship',
    terms:
      'Every recipient gets a full-price conference ticket with the same access as a paid attendee. Scholarships do not include travel, lodging or transportation assistance. North Carolina applicants are awarded first, then out-of-state applicants based on need.',
  },
};

export function scholarshipProgramInfo(
  eventSlug: string,
): ScholarshipProgramInfo | null {
  return Object.hasOwn(SCHOLARSHIP_PROGRAMS, eventSlug)
    ? SCHOLARSHIP_PROGRAMS[eventSlug]
    : null;
}
