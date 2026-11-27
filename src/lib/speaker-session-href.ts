/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Build a stable public speaker-session link from the event slug and session identity. */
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
