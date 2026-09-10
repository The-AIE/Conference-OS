/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1973: when does an event's public landing page render the organization's
 * composed homepage section plan instead of the fixed event landing page?
 *
 * All three must hold:
 * 1. The organization has ADOPTED the section registry (explicit
 *    HomepageSection rows). The zero-row DEFAULT_SECTION_ORDER fallback is a
 *    root-page compatibility shape, not an owner-composed page, so it never
 *    replaces an event's own landing page.
 * 2. The event is the organization's featured event.
 * 3. No demo-role projection is active — that path projects the event through
 *    the demo allowlist and renders the standard sections read-only.
 *
 * Pure so it can be unit-tested without the page's data loading.
 */
export interface FeaturedEventCompositionInput {
  readonly adopted: boolean;
  readonly featuredEventId: string | null;
  readonly eventId: string;
  readonly demoRole: string | null;
}

export function shouldRenderComposedFeaturedEvent({
  adopted,
  featuredEventId,
  eventId,
  demoRole,
}: FeaturedEventCompositionInput): boolean {
  if (!adopted) return false;
  if (!featuredEventId || featuredEventId !== eventId) return false;
  if (demoRole) return false;
  return true;
}
