/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Use one public session deep-link for speaker cards, directories, and past-speaker grids so
 * layouts cannot drift. Link to the schedule page with the #session-<id> hash honored by its
 * board and table.
 */
export function speakerSessionHref(
  eventSlug: string,
  sessionId: string,
): string {
  return `/events/${eventSlug}/schedule#session-${sessionId}`;
}

/** Event-scoped speaker profile path (name / slugified name). */
export function speakerProfileHref(
  eventSlug: string,
  speakerAnchor: string,
): string {
  return `/events/${eventSlug}/speakers/${speakerAnchor}`;
}
