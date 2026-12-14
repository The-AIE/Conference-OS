/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
  isEventSellableTicketsSoldOut,
  nativePaidCheckoutBlockedReason,
  nativeRegisterPath,
  normalizeExternalTicketUrl,
  publicCtaHrefError,
  publicTicketCtaLabel,
  readExternalTicketUrl,
  readPublicCtaHref,
  resolvePublicTicketCta,
} from '@/lib/external-ticket';
import { HttpUrlValidationError } from '@/lib/url-validation';

const future = new Date('2030-06-01T12:00:00.000Z');
const past = new Date('2020-06-01T12:00:00.000Z');
const now = new Date('2026-07-26T12:00:00.000Z');

describe('normalizeExternalTicketUrl', () => {
  it('accepts https URLs and normalizes them', () => {
    expect(normalizeExternalTicketUrl(' https://www.eventbrite.com/event ')).toBe(
      'https://www.eventbrite.com/event'
    );
  });

  it('clears empty values', () => {
    expect(normalizeExternalTicketUrl('')).toBeNull();
    expect(normalizeExternalTicketUrl('   ')).toBeNull();
    expect(normalizeExternalTicketUrl(null)).toBeNull();
  });

  it('rejects http (https only)', () => {
    expect(() => normalizeExternalTicketUrl('http://www.eventbrite.com/event')).toThrow(
      /HTTPS/
    );
  });

  it('rejects non-public hostnames and unsafe schemes', () => {
    expect(() => normalizeExternalTicketUrl('https://localhost/x')).toThrow(
      HttpUrlValidationError
    );
    expect(() => normalizeExternalTicketUrl('javascript:alert(1)')).toThrow(
      HttpUrlValidationError
    );
  });
});

describe('primary CTA public read contract', () => {
  it.each([
    ['legacy backslash', 'http://partner.example/\\signup', null],
    ['legacy private host', 'http://localhost/signup', null],
    ['http', 'http://tickets.example.org/event', 'http://tickets.example.org/event'],
    ['https', 'https://tickets.example.org/event', 'https://tickets.example.org/event'],
    ['site-relative', '/events/demo/register', '/events/demo/register'],
    ['malformed', 'not a URL', null],
    ['unsafe scheme', 'javascript:alert(1)', null],
  ])('handles %s values consistently', (_case, value, expected) => {
    expect(readPublicCtaHref(value)).toBe(expected);
  });
});

describe('primary CTA organizer editor contract', () => {
  it.each([
    ['http', 'http://tickets.example.org/event', true],
    ['https', 'https://tickets.example.org/event', false],
    ['site-relative', '/events/demo/register', false],
    ['malformed', 'not a URL', true],
    ['unsafe scheme', 'javascript:alert(1)', true],
  ])('enforces HTTPS-or-site-relative for %s', (_case, value, hasError) => {
    const error = publicCtaHrefError(value);
    expect(Boolean(error)).toBe(hasError);
    if (hasError) expect(error).toMatch(/HTTPS|https:\/\//i);
  });
});

describe('isEventRegistrationClosed', () => {
  it('closes COMPLETED and CANCELLED regardless of endDate', () => {
    expect(
      isEventRegistrationClosed({
        status: 'COMPLETED',
        endDate: future,
        now,
      })
    ).toBe(true);
    expect(
      isEventRegistrationClosed({
        status: 'CANCELLED',
        endDate: future,
        now,
      })
    ).toBe(true);
  });

  it('closes when endDate is in the past', () => {
    expect(
      isEventRegistrationClosed({
        status: 'PUBLISHED',
        endDate: past,
        now,
      })
    ).toBe(true);
  });

  it('stays open for live published events', () => {
    expect(
      isEventRegistrationClosed({
        status: 'PUBLISHED',
        endDate: future,
        now,
      })
    ).toBe(false);
  });
});

describe('resolvePublicTicketCta', () => {
  const base = {
    eventSlug: 'orbital-summit-2026',
    status: 'PUBLISHED',
    endDate: future,
    now,
  };

  it('hides CTAs when sales are closed', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: false,
        externalTicketUrl: 'https://www.eventbrite.com/x',
      })
    ).toEqual({ kind: 'hidden' });
  });

  it('hides CTAs for past or cancelled events even when sales are open', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        status: 'COMPLETED',
        externalTicketUrl: 'https://www.eventbrite.com/x',
      })
    ).toEqual({ kind: 'hidden' });
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        endDate: past,
        externalTicketUrl: 'https://www.eventbrite.com/x',
      })
    ).toEqual({ kind: 'hidden' });
  });

  it('returns external CTA when URL is set and event is open', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: 'https://lu.ma/orbital',
      })
    ).toEqual({
      kind: 'external',
      href: 'https://lu.ma/orbital',
      external: true,
    });
  });

  it('returns native /register when no external URL', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: null,
      })
    ).toEqual({
      kind: 'native',
      href: nativeRegisterPath('orbital-summit-2026'),
      external: false,
    });
  });

  it('hides CTAs when the stored URL is corrupt (never falls back to native)', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: 'http://insecure.example/path',
      })
    ).toEqual({ kind: 'hidden' });
  });

  it('hides CTAs when the viewer is already registered (#1231 / #1211)', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: null,
        alreadyRegistered: true,
      })
    ).toEqual({ kind: 'hidden' });
    // Even external destinations hide once the visitor already has a seat.
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: 'https://lu.ma/orbital',
        alreadyRegistered: true,
      })
    ).toEqual({ kind: 'hidden' });
  });

  it('hides native CTAs when every sellable tier is sold out (#1231)', () => {
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: null,
        allSellableTicketsSoldOut: true,
      })
    ).toEqual({ kind: 'hidden' });
  });

  it('does not let sold-out hide an external ticket CTA', () => {
    // Third-party inventory is not reflected in TicketType.sold.
    expect(
      resolvePublicTicketCta({
        ...base,
        ticketSaleOpen: true,
        externalTicketUrl: 'https://lu.ma/orbital',
        allSellableTicketsSoldOut: true,
      })
    ).toEqual({
      kind: 'external',
      href: 'https://lu.ma/orbital',
      external: true,
    });
  });
});

describe('isEventSellableTicketsSoldOut', () => {
  it('returns true when every non-comped/scholarship tier is sold out', () => {
    expect(
      isEventSellableTicketsSoldOut([
        { quantity: 100, sold: 100 },
        { quantity: 50, sold: 50 },
      ])
    ).toBe(true);
  });

  it('returns false when any sellable tier still has remaining inventory', () => {
    expect(
      isEventSellableTicketsSoldOut([
        { quantity: 100, sold: 100 },
        { quantity: 50, sold: 49 },
      ])
    ).toBe(false);
  });

  it('ignores comped and scholarship tiers when deciding sold-out', () => {
    expect(
      isEventSellableTicketsSoldOut([
        { quantity: 10, sold: 10, isComped: true },
        { quantity: 5, sold: 0, isScholarship: true },
        { quantity: 20, sold: 20 },
      ])
    ).toBe(true);
    expect(
      isEventSellableTicketsSoldOut([
        { quantity: 10, sold: 10, isComped: true },
        { quantity: 20, sold: 5 },
      ])
    ).toBe(false);
  });

  it('treats an empty sellable set as sold out (nothing to buy)', () => {
    expect(isEventSellableTicketsSoldOut([])).toBe(true);
    expect(
      isEventSellableTicketsSoldOut([
        { quantity: 100, sold: 0, isComped: true },
        { quantity: 50, sold: 0, isScholarship: true },
      ])
    ).toBe(true);
  });

  it('uses quantity - sold <= 0 (not holds-aware occupied counts)', () => {
    // Over-sold counter still counts as sold out.
    expect(
      isEventSellableTicketsSoldOut([{ quantity: 10, sold: 12 }])
    ).toBe(true);
    expect(
      isEventSellableTicketsSoldOut([{ quantity: 10, sold: 0 }])
    ).toBe(false);
  });
});

describe('publicTicketCtaLabel', () => {
  it('labels native sales-open CTAs "Buy Tickets"', () => {
    expect(publicTicketCtaLabel({ kind: 'native' })).toBe('Buy Tickets');
  });

  it('keeps the external path labeled "Register"', () => {
    expect(publicTicketCtaLabel({ kind: 'external' })).toBe('Register');
  });

  it('returns null when the CTA is hidden', () => {
    expect(publicTicketCtaLabel({ kind: 'hidden' })).toBeNull();
  });
});

describe('native paid checkout gate', () => {
  it('blocks when any non-empty external URL is configured', () => {
    expect(hasExternalTicketConfigured('https://www.eventbrite.com/x')).toBe(true);
    expect(hasExternalTicketConfigured('  ')).toBe(false);
    expect(hasExternalTicketConfigured(null)).toBe(false);
    expect(
      nativePaidCheckoutBlockedReason('https://www.eventbrite.com/x')
    ).toMatch(/external/i);
    expect(nativePaidCheckoutBlockedReason(null)).toBeNull();
  });

  it('blocks even when the stored URL fails read-side sanitize', () => {
    // Fail closed: if the column is set, native checkout stays off.
    expect(hasExternalTicketConfigured('http://bad.example')).toBe(true);
    expect(readExternalTicketUrl('http://bad.example')).toBeNull();
    expect(nativePaidCheckoutBlockedReason('http://bad.example')).not.toBeNull();
  });
});

it("allows an unchanged legacy CTA in the editor but rejects changed insecure values", () => {
  expect(publicCtaHrefError("http://partner.example/signup", "http://partner.example/signup")).toBeUndefined();
  expect(publicCtaHrefError("http://other.example/signup", "http://partner.example/signup")).toMatch(/HTTPS/);
});
