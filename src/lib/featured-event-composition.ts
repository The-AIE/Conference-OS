/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Use the composed homepage only for the organization's featured event after explicit
 * section-registry adoption and without a demo-role projection. The zero-row default is not an
 * adopted plan, and demo views retain standard allowlisted sections.
 */
import { readPublicCtaHref } from '@/lib/external-ticket';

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
 * Prefer the registration destination when the standard hero availability gate allows it, requiring
 * purchasable inventory for native checkout. Otherwise use the validated configured pre-sale CTA,
 * never the page itself.
 */
export function resolveComposedHeroCta(input: {
  readonly showRegister: boolean;
  readonly ticketCta: { readonly kind: 'hidden' } | { readonly kind: 'native' | 'external'; readonly href: string };
  readonly heroCtaLabel: string | null | undefined;
  readonly heroCtaHref: string | null | undefined;
  readonly nativeOrigins?: readonly string[];
}): ComposedHeroCta | null {
  if (input.showRegister && input.ticketCta.kind !== 'hidden') {
    return {
      href: input.ticketCta.href,
      external: input.ticketCta.kind === 'external',
    };
  }
  const label = input.heroCtaLabel?.trim();
  const href = readPublicCtaHref(input.heroCtaHref);
  // A saved register URL must not bypass the availability result that just hid registration.
  if (href) {
    const isSiteRelative = href.startsWith('/');
    const parsed = new URL(href, 'https://site.example');
    const nativeOrigins = new Set(
      (input.nativeOrigins ?? []).flatMap((candidate) => {
        try {
          return [new URL(candidate).origin];
        } catch {
          return [];
        }
      }),
    );
    const targetsNativeOrigin = isSiteRelative || nativeOrigins.has(parsed.origin);
    const targetsNativeRegistration =
      /^\/register(?:\/|$)/.test(parsed.pathname) ||
      /\/events\/[^/]+\/register(?:\/|$)/.test(parsed.pathname);
    if (targetsNativeOrigin && targetsNativeRegistration) return null;
  }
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
