/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Client-safe Meetup constants (no server-only deps).
 * Server GraphQL / iCal helpers live in `src/lib/meetup.ts`.
 */

export const MEETUP_GROUP_SLUG = "all-things-ai-live";
export const MEETUP_GROUP_URL = `https://www.meetup.com/${MEETUP_GROUP_SLUG}/`;
export const MEETUP_ICAL_URL = `https://www.meetup.com/${MEETUP_GROUP_SLUG}/events/ical/`;
