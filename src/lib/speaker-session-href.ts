/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public deep-link to a session from speaker surfaces (flip cards, directory,
 * past-speakers grid). Owns the destination so Orbit/Broadside/homepage cannot
 * drift (#833).
 *
 * Matches the long-standing SpeakerCard back-face path: schedule page with a
 * `#session-<id>` hash the board/table honor.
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
