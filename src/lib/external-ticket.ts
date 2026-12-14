/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Use validated external HTTPS ticket destinations and reject native paid checkout when configured.
 * Administrative comped paths continue to use native Registration rows.
 */

import { isValidUrlOrPath, urlFieldError } from '@/lib/url-field-guard';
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

/** Hide registration for completed or cancelled events and for events whose end date has passed. */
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
 * Hide native ticket actions when no non-comped, non-scholarship tier has quantity above sold,
 * while external inventory remains independent. Use the loaded denormalized sold counts to keep
 * header branding cheap rather than issuing hold-aware aggregate queries.
 */
export type SellableTicketInventoryRow = {
  quantity: number;
  sold: number;
  isComped?: boolean;
  isScholarship?: boolean;
};

export function isEventSellableTicketsSoldOut(
  tickets: readonly SellableTicketInventoryRow[]
): boolean {
  const sellable = tickets.filter(
    (ticket) => ticket.isComped !== true && ticket.isScholarship !== true
  );
  if (sellable.length === 0) return true;
  return sellable.every((ticket) => ticket.quantity - ticket.sold <= 0);
}

/**
 * Hide ticket actions for closed sales, past events, or already-registered viewers; otherwise use a
 * valid external HTTPS destination or native /register with sellable inventory. Optional viewer and
 * sold-out flags default false for callers that do not provide them.
 */
export function resolvePublicTicketCta(input: {
  eventSlug: string;
  ticketSaleOpen: boolean;
  externalTicketUrl?: string | null;
  status: string;
  endDate: Date | string;
  now?: Date;
  /** Hide when the signed-in visitor already holds a non-cancelled Registration. */
  alreadyRegistered?: boolean;
  /**
   * Hide native CTAs when every non-comped/scholarship TicketType is sold out.
   * Ignored for external CTAs (local inventory does not gate third-party sales).
   */
  allSellableTicketsSoldOut?: boolean;
}): PublicTicketCta {
  if (input.alreadyRegistered) {
    return { kind: 'hidden' };
  }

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

  if (input.allSellableTicketsSoldOut) {
    return { kind: 'hidden' };
  }

  return {
    kind: 'native',
    href: nativeRegisterPath(input.eventSlug),
    external: false,
  };
}

/**
 * Label native purchase actions Buy Tickets and external actions Register. Hidden actions have no
 * label.
 */
export function publicTicketCtaLabel(
  cta: Pick<PublicTicketCta, 'kind'>
): string | null {
  if (cta.kind === 'hidden') return null;
  if (cta.kind === 'native') return 'Buy Tickets';
  return 'Register';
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

/** Read safe stored actions, including legacy public HTTP links; new writes require HTTPS. */
export function readPublicCtaHref(value: string | null | undefined): string | null {
  try {
    if (/^\s*http:\/\//i.test(value ?? '') && isValidUrlOrPath(value?.trim() ?? '')) return normalizeOptionalHttpUrl(value, { label: 'Hero CTA URL' });
    return normalizePublicCtaHref(value);
  } catch {
    return null;
  }
}

/** Browser-safe validation for the organizer's public primary action field. */
export function publicCtaHrefError(value: string, existingHref?: string | null): string | undefined {
  if (value.trim() === existingHref?.trim() && readPublicCtaHref(value)) return undefined;
  const error = urlFieldError(value, {
    label: 'Primary CTA link',
    allowSiteRelativePath: true,
  });
  if (error) return error;
  if (/^\s*http:\/\//i.test(value)) {
    return 'Primary CTA link must use HTTPS or a site path starting with /.';
  }
  return undefined;
}

/** Require HTTPS or a site path for newly supplied or changed public actions. */
export function normalizePublicCtaHref(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw new HttpUrlValidationError(
      'Hero CTA URL must be an HTTPS URL or site-relative path.'
    );
  }
  const href = value.trim();
  if (!href) return null;
  if (href.length > 2048 || !isValidUrlOrPath(href)) {
    throw new HttpUrlValidationError(
      'Hero CTA URL must be an HTTPS URL or site-relative path.'
    );
  }
  if (href.startsWith('/')) return href;
  const normalized = normalizeOptionalHttpUrl(href, { label: 'Hero CTA URL' });
  if (!normalized?.startsWith('https://')) {
    throw new HttpUrlValidationError(
      'Hero CTA URL must use HTTPS or a site-relative path.'
    );
  }
  return normalized;
}

export const EXTERNAL_TICKET_REGISTRATION_COPY = 'Registration open. View ticket options.';
