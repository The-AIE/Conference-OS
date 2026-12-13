/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isValidUrlOrPath } from '@/lib/url-field-guard';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

/**
 * Use the composed homepage only for the organization's featured event after explicit
 * section-registry adoption and without a demo-role projection. The zero-row default is not an
 * adopted plan, and demo views retain standard allowlisted sections.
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
  /** Label resolved with the destination; omitted to use the event-type default. */
  readonly label?: string;
}

/**
 * Prefer the registration destination when the standard hero availability gate allows it. A hidden
 * registration action may use the configured pre-sale CTA only when its caller proves that fallback is
 * safe (sales closed, registration open, and no configured external-ticket field).
 */
export function resolveComposedHeroCta(input: {
  readonly showRegister: boolean;
  readonly ticketCta: { readonly kind: 'hidden' } | { readonly kind: 'native' | 'external'; readonly href: string };
  readonly allowCustomFallback: boolean;
  readonly heroCtaLabel: string | null | undefined;
  readonly heroCtaHref: string | null | undefined;
}): ComposedHeroCta | null {
  if (input.showRegister && input.ticketCta.kind !== 'hidden') {
    const label = input.heroCtaLabel?.trim();
    const hasCustomDestination = Boolean(input.heroCtaHref?.trim());
    return {
      href: input.ticketCta.href,
      external: input.ticketCta.kind === 'external',
      ...(label && !hasCustomDestination ? { label } : {}),
    };
  }
  if (input.ticketCta.kind !== 'hidden' || !input.allowCustomFallback) return null;
  const label = input.heroCtaLabel?.trim();
  const href = input.heroCtaHref?.trim();
  if (label && href && href.length <= 2048 && !/[\s\p{Cc}]/u.test(href) && isValidUrlOrPath(href)) {
    if (href.startsWith('/')) return { href, external: false, label };
    try {
      const normalized = normalizeOptionalHttpUrl(href);
      if (normalized?.startsWith('https://')) return { href: normalized, external: true, label };
    } catch { /* Fail closed for invalid or non-public destinations. */ }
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
