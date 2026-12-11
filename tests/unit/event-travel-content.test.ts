/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  EMPTY_TRAVEL_CONTENT,
  MAX_HOTEL_BLOCKS,
  hasTravelSectionData,
  isValidDateOnly,
  normalizeTravelContentForSave,
  sanitizeHotelBlock,
  sanitizeTravelContent,
} from '@/lib/event-travel-content';

describe('isValidDateOnly', () => {
  it('accepts a well-formed calendar date', () => {
    expect(isValidDateOnly('2026-09-30')).toBe(true);
  });

  it('rejects an impossible calendar date (not just a regex match)', () => {
    expect(isValidDateOnly('2026-02-30')).toBe(false);
  });

  it('rejects non-date-only strings', () => {
    expect(isValidDateOnly('2026-09-30T00:00:00Z')).toBe(false);
    expect(isValidDateOnly('not-a-date')).toBe(false);
    expect(isValidDateOnly('')).toBe(false);
  });
});

describe('sanitizeHotelBlock', () => {
  it('drops a hotel with no usable name — never a nameless placeholder card', () => {
    expect(sanitizeHotelBlock({ name: '   ', rate: '$100' })).toBeNull();
    expect(sanitizeHotelBlock({})).toBeNull();
    expect(sanitizeHotelBlock(null)).toBeNull();
    expect(sanitizeHotelBlock('not an object')).toBeNull();
  });

  it('trims and keeps every valid field', () => {
    const hotel = sanitizeHotelBlock({
      id: 'hotel-1',
      name: '  Marriott Marquis  ',
      rate: ' $189/night ',
      bookingDeadline: '2026-09-30',
      bookingUrl: 'https://example.com/book',
      address: ' 780 Mission St ',
      notes: ' mention code XYZ ',
    });
    expect(hotel).toEqual({
      id: 'hotel-1',
      name: 'Marriott Marquis',
      rate: '$189/night',
      bookingDeadline: '2026-09-30',
      bookingUrl: 'https://example.com/book',
      address: '780 Mission St',
      notes: 'mention code XYZ',
    });
  });

  it('drops an invalid booking deadline rather than storing garbage', () => {
    const hotel = sanitizeHotelBlock({
      name: 'Overflow Inn',
      bookingDeadline: 'next Tuesday',
    });
    expect(hotel?.bookingDeadline).toBeNull();
  });

  it('drops a non-http(s) booking URL (e.g. javascript:)', () => {
    const hotel = sanitizeHotelBlock({
      name: 'Overflow Inn',
      bookingUrl: 'javascript:alert(1)',
    });
    expect(hotel?.bookingUrl).toBeNull();
  });

  it.each([
    ['schemeless domain', 'hotel.example/book', 'https://hotel.example/book'],
    ['whitespace-only optional link', '   ', null], ['unsafe scheme', 'javascript:alert(1)', null], ['capped whitespace', 'https://hotel.example/'.padEnd(1999, 'x') + ' TAIL', 'https://hotel.example/'.padEnd(1999, 'x')],
  ])('normalizes a %s without broadening safe booking-link schemes', (_case, bookingUrl, expected) => {
    expect(sanitizeHotelBlock({ name: 'Overflow Inn', bookingUrl })?.bookingUrl).toBe(expected);
  });

  it.each([1991, 1992, 1993, 1999, 2000, 2001])('caps a %s-character bare link after adding its scheme and stays idempotent', length => {
    const bookingUrl = 'hotel.example/'.padEnd(length - 4, 'x') + 'TAIL';
    const accepted = normalizeTravelContentForSave({ hotels: [{ id: 'boundary', name: 'Hotel', bookingUrl }] })!;
    expect(accepted.hotels[0].bookingUrl).toBe(('https://' + bookingUrl).slice(0, 2000));
    expect(sanitizeTravelContent(accepted)).toEqual(accepted); expect(normalizeTravelContentForSave(accepted)).toEqual(accepted);
  });

  it.each(['2026-02-30', 'next Tuesday'])('clears invalid optional deadline %s', bookingDeadline => {
    expect(sanitizeHotelBlock({ name: 'Overflow Inn', bookingDeadline })?.bookingDeadline).toBeNull();
  });

  it('generates a stable id when none is supplied', () => {
    const hotel = sanitizeHotelBlock({ name: 'No Id Inn' });
    expect(hotel?.id).toBeTruthy();
    expect(typeof hotel?.id).toBe('string');
  });
});

describe('sanitizeTravelContent', () => {
  it('falls back to empty content for unknown/invalid shapes — never throws', () => {
    expect(sanitizeTravelContent(null)).toEqual(EMPTY_TRAVEL_CONTENT);
    expect(sanitizeTravelContent(undefined)).toEqual(EMPTY_TRAVEL_CONTENT);
    expect(sanitizeTravelContent('garbage')).toEqual(EMPTY_TRAVEL_CONTENT);
    expect(sanitizeTravelContent(42)).toEqual(EMPTY_TRAVEL_CONTENT);
  });

  it('filters out invalid hotel entries but keeps valid ones', () => {
    const result = sanitizeTravelContent({
      hotels: [
        { name: 'Good Hotel', rate: '$100' },
        { name: '' }, // dropped: no name
        'not an object', // dropped
        { name: 'Second Good Hotel' },
      ],
      transitInfo: 'Fly into SFO.',
    });
    expect(result.hotels).toHaveLength(2);
    expect(result.hotels.map((h) => h.name)).toEqual([
      'Good Hotel',
      'Second Good Hotel',
    ]);
    expect(result.transitInfo).toBe('Fly into SFO.');
  });

  it('caps hotel blocks at MAX_HOTEL_BLOCKS', () => {
    const hotels = Array.from({ length: MAX_HOTEL_BLOCKS + 10 }, (_, i) => ({
      name: `Hotel ${i}`,
    }));
    const result = sanitizeTravelContent({ hotels });
    expect(result.hotels).toHaveLength(MAX_HOTEL_BLOCKS);
  });

  it('normalizes a blank transitInfo to null (never an empty-string placeholder)', () => {
    expect(sanitizeTravelContent({ hotels: [], transitInfo: '   ' }).transitInfo).toBeNull();
  });
});

describe('normalizeTravelContentForSave', () => {
  it('rejects a malformed hotel row instead of silently dropping it', () => {
    expect(normalizeTravelContentForSave({ hotels: [{ name: 'Kept Hotel' }, { name: '   ' }], transitInfo: 'Kept transit' })).toBeNull(); expect(normalizeTravelContentForSave({ hotels: Array(1) })).toBeNull();
  });
});

describe('hasTravelSectionData', () => {
  it('is false when there is nothing to show', () => {
    expect(hasTravelSectionData(EMPTY_TRAVEL_CONTENT, false)).toBe(false);
  });

  it('is true from hotels alone', () => {
    const content = sanitizeTravelContent({ hotels: [{ name: 'Hotel A' }] });
    expect(hasTravelSectionData(content, false)).toBe(true);
  });

  it('is true from transit info alone', () => {
    const content = sanitizeTravelContent({ transitInfo: 'Fly into SFO.' });
    expect(hasTravelSectionData(content, false)).toBe(true);
  });

  it('is true from reused venue parking info alone (no hotels/transit needed)', () => {
    expect(hasTravelSectionData(EMPTY_TRAVEL_CONTENT, true)).toBe(true);
  });
});
