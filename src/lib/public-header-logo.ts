/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { CONFERENCEOS_MARK_PATH } from '@/lib/product-brand';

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
 * 3. Committed ConferenceOS product mark — never a rocket + "Conference"
 *
 * Always returns a site-relative or absolute URL string the header can put
 * in an <img src>. Callers must not invent a second product asset path.
 */
export function resolvePublicHeaderLogo(input: {
  eventLogo?: string | null;
  orgLogo?: string | null;
}): string {
  return (
    nonBlank(input.eventLogo) ??
    nonBlank(input.orgLogo) ??
    CONFERENCEOS_MARK_PATH
  );
}
