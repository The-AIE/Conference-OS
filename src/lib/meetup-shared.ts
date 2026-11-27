/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Client-safe Meetup constants (no server-only deps, no environment reads).
 * Server GraphQL / iCal helpers, and the deployment's configured group
 * (`MEETUP_GROUP_SLUG`), live in `src/lib/meetup.ts`: a browser bundle cannot
 * read a non-public environment variable, so nothing here depends on one.
 */

/** Env name only. The value is this deployment's Meetup group slug. */
export const MEETUP_GROUP_SLUG_ENV = "MEETUP_GROUP_SLUG";

const MEETUP_GROUP_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Validate a Meetup group slug. Missing, blank, and any value that is not a
 * lowercase slug throw. There is no built-in group.
 */
export function requireMeetupGroupSlug(
  value: string | null | undefined,
): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!MEETUP_GROUP_RE.test(trimmed)) {
    throw new Error(`${MEETUP_GROUP_SLUG_ENV} is not configured`);
  }
  return trimmed;
}

/** The slug when valid, otherwise an empty string. Never throws. */
export function optionalMeetupGroupSlug(
  value: string | null | undefined,
): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return MEETUP_GROUP_RE.test(trimmed) ? trimmed : "";
}

export function meetupGroupUrl(slug: string): string {
  return `https://www.meetup.com/${requireMeetupGroupSlug(slug)}/`;
}

export function meetupIcalUrl(slug: string): string {
  return `https://www.meetup.com/${requireMeetupGroupSlug(slug)}/events/ical/`;
}

// #1066 review fix: moved from meetup-member-link.ts, which has top-level
// server-only imports (prisma, @clerk/backend, @/lib/auth). A client
// component only needing this key string was importing the whole
// server-only module and breaking the Next.js build.
export const MEETUP_MEMBER_KARMA_KEY = "meetup_member";
export const MEETUP_ATTENDANCE_KARMA_KEY = "meetup_attendance";
