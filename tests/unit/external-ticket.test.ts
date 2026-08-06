/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
  nativePaidCheckoutBlockedReason,
  nativeRegisterPath,
  normalizeExternalTicketUrl,
  readExternalTicketUrl,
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
