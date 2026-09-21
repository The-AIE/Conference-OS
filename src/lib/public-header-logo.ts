/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

function nonBlank(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve the public header mark for event vs site-level surfaces (#834).
 *
 * Priority:
 * 1. Event logo when the header is rendering an event surface
 * 2. Organization logo on site-level pages (or when the event has no mark)
 *
 * Returns null when neither is set: the ConferenceOS product mark belongs to
 * the organizer backend only and never appears on public pages, so the header
 * falls back to the event or organization name as text.
 */
export function resolvePublicHeaderLogo(input: {
  eventLogo?: string | null;
  orgLogo?: string | null;
}): string | null {
  return nonBlank(input.eventLogo) ?? nonBlank(input.orgLogo);
}
