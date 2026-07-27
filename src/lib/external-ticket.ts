/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Third-party ticket link helpers (#784).
 *
 * When an event has `externalTicketUrl`, public register/buy CTAs point at that
 * HTTPS page and native paid cart/checkout is refused server-side. Comped paths
 * (media, staff, volunteers, sponsor claims) stay on native Registration rows.
 */

import {
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';

/** Event statuses that must not show a register/buy CTA. */
const CLOSED_EVENT_STATUSES = new Set(['COMPLETED', 'CANCELLED']);

export type PublicTicketCta =
  | { kind: 'hidden' }
  | {
      kind: 'native';
      href: string;
      external: false;
    }
  | {
      kind: 'external';
      href: string;
      external: true;
    };

export function normalizeExternalTicketUrl(value: unknown): string | null {
  const normalized = normalizeOptionalHttpUrl(value, {
    label: 'External ticket URL',
  });
  if (!normalized) return null;
  if (!normalized.startsWith('https://')) {
    throw new HttpUrlValidationError('External ticket URL must use HTTPS.');
  }
  return normalized;
}

/**
 * Read-side sanitizer: only return a stored URL if it is still a public HTTPS
 * address. Corrupt or legacy non-https values are treated as unset (fail closed
 * for outbound CTAs; native block uses truthiness of the raw column).
 */
export function readExternalTicketUrl(
  value: string | null | undefined
): string | null {
  if (!value?.trim()) return null;
  try {
    return normalizeExternalTicketUrl(value);
  } catch {
    return null;
  }
}

/** True when the raw column is non-empty (native checkout must stay closed). */
export function hasExternalTicketConfigured(
  value: string | null | undefined
): boolean {
  return Boolean(value?.trim());
}

/**
 * Closed/past events must not show register CTAs (#745 / #784).
 * COMPLETED and CANCELLED always close; otherwise past endDate closes.
 */
export function isEventRegistrationClosed(input: {
  status: string;
  endDate: Date | string;
  now?: Date;
}): boolean {
  if (CLOSED_EVENT_STATUSES.has(input.status)) return true;
  const end =
    input.endDate instanceof Date ? input.endDate : new Date(input.endDate);
  if (Number.isNaN(end.getTime())) return false;
  const now = input.now ?? new Date();
  return end.getTime() < now.getTime();
}

export function nativeRegisterPath(eventSlug: string): string {
  return `/events/${eventSlug}/register`;
}

/**
 * Resolve the public register/buy CTA for hero, tickets band, nav, sessions.
 *
 * - Closed/past → hidden
 * - Valid external HTTPS URL + sales open → external (new tab)
 * - No external + sales open → native /register
 * - Sales closed → hidden
 */
export function resolvePublicTicketCta(input: {
  eventSlug: string;
  ticketSaleOpen: boolean;
  externalTicketUrl?: string | null;
  status: string;
  endDate: Date | string;
  now?: Date;
}): PublicTicketCta {
  if (
    isEventRegistrationClosed({
      status: input.status,
      endDate: input.endDate,
      now: input.now,
    })
  ) {
    return { kind: 'hidden' };
  }

  if (!input.ticketSaleOpen) {
    return { kind: 'hidden' };
  }

  // Column set → never fall back to native CTAs (matches server-side block).
  // Valid HTTPS → external link; corrupt value → hide until organizer fixes.
  if (hasExternalTicketConfigured(input.externalTicketUrl)) {
    const external = readExternalTicketUrl(input.externalTicketUrl);
    if (external) {
      return { kind: 'external', href: external, external: true };
    }
    return { kind: 'hidden' };
  }

  return {
    kind: 'native',
    href: nativeRegisterPath(input.eventSlug),
    external: false,
  };
}

/**
 * Server guard for public paid registration / Stripe checkout.
 * Comped admin paths must not call this.
 */
export function nativePaidCheckoutBlockedReason(
  externalTicketUrl: string | null | undefined
): string | null {
  if (!hasExternalTicketConfigured(externalTicketUrl)) return null;
  return 'Ticket sales for this event are handled on an external page. Native checkout is disabled.';
}
