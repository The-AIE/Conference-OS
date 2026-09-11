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

export interface ComposedHeroCta {
  readonly href: string;
  readonly external: boolean;
  /** Present only for the owner's pre-sale CTA; registration uses the default label. */
  readonly label?: string;
}

/**
 * The composed hero's primary button on the featured event's page (#1973):
 * the registration destination whenever the standard hero's gate allows it
 * (hidden → none, external → the external URL, native → /register with
 * purchasable inventory); otherwise the owner's configured hero CTA from
 * EventPageConfig (e.g. "Get the announcements" → the save-the-date page),
 * which the event page writer already validated as https or site-relative.
 * Never the page itself.
 */
export function resolveComposedHeroCta(input: {
  readonly showRegister: boolean;
  readonly ticketCta: { readonly kind: 'hidden' } | { readonly kind: 'native' | 'external'; readonly href: string };
  readonly heroCtaLabel: string | null | undefined;
  readonly heroCtaHref: string | null | undefined;
}): ComposedHeroCta | null {
  if (input.showRegister && input.ticketCta.kind !== 'hidden') {
    return {
      href: input.ticketCta.href,
      external: input.ticketCta.kind === 'external',
    };
  }
  const label = input.heroCtaLabel?.trim();
  const href = input.heroCtaHref?.trim();
  if (label && href) {
    return { href, external: /^https?:\/\//i.test(href), label };
  }
  return null;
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
