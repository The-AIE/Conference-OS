/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Client-safe Meetup constants (no server-only deps).
 * Server GraphQL / iCal helpers live in `src/lib/meetup.ts`.
 */

export const MEETUP_GROUP_SLUG = "all-things-ai-live";
export const MEETUP_GROUP_URL = `https://www.meetup.com/${MEETUP_GROUP_SLUG}/`;
export const MEETUP_ICAL_URL = `https://www.meetup.com/${MEETUP_GROUP_SLUG}/events/ical/`;

// #1066 review fix: moved from meetup-member-link.ts, which has top-level
// server-only imports (prisma, @clerk/backend, @/lib/auth). A client
// component only needing this key string was importing the whole
// server-only module and breaking the Next.js build.
export const MEETUP_MEMBER_KARMA_KEY = "meetup_member";
export const MEETUP_ATTENDANCE_KARMA_KEY = "meetup_attendance";
