/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { format } from 'date-fns';
import { describe, expect, it } from 'vitest';
import {
  eventDisplayDates,
  eventDisplayDays,
  formatEventDateRange,
} from '../../src/lib/format-time';
import { eventCalendarDays, formatCalendarDaysLabel } from '../../src/lib/event-calendar';
import { formatEventBarDates } from '../../src/lib/public-header-nav';
import { formatCardDateRange } from '../../src/lib/recording-event';

/**
 * Public event dates are read in the event's own timezone (#147, display
 * half). The suite pins TZ=UTC (vitest.config), which is Vercel's zone and the
 * one where formatting the server clock shows the wrong day.
 */

const NY = 'America/New_York';

// All Things AI Holiday Social: Dec 15, 2026, 6:00–8:30 PM ET.
const SOCIAL_START = '2026-12-15T23:00:00.000Z';
const SOCIAL_END = '2026-12-16T01:30:00.000Z';

describe('evening ET event whose end crosses midnight UTC', () => {
  it('is not vacuous: the runtime zone is UTC, where the raw end is the next day', () => {
    expect(new Date(SOCIAL_END).getTimezoneOffset()).toBe(0);
    expect(format(new Date(SOCIAL_START), 'MMMM d, yyyy')).toBe('December 15, 2026');
    expect(format(new Date(SOCIAL_END), 'MMMM d, yyyy')).toBe('December 16, 2026');
  });

  it('shows one local day on the landing hero and Date card', () => {
    expect(formatEventDateRange(SOCIAL_START, SOCIAL_END, NY)).toBe('December 15, 2026');
    expect(formatEventDateRange(new Date(SOCIAL_START), new Date(SOCIAL_END), NY)).toBe(
      'December 15, 2026'
    );
  });

  it('agrees with the events bar, directory card, featured hero and calendar links', () => {
    expect(formatEventBarDates(SOCIAL_START, SOCIAL_END, NY)).toBe('Dec 15');

    const card = eventDisplayDates(SOCIAL_START, SOCIAL_END, NY);
    expect(`${format(card.start, 'MMM d, yyyy')} – ${format(card.end, 'MMM d, yyyy')}`).toBe(
      'Dec 15, 2026 – Dec 15, 2026'
    );
    expect(formatCardDateRange(card.start, card.end, format)).toBe('Dec 15, 2026');

    const days = eventCalendarDays({
      startDate: new Date(SOCIAL_START),
      endDate: new Date(SOCIAL_END),
      timezone: NY,
    });
    expect(days).toEqual({
      start: '2026-12-15',
      endInclusive: '2026-12-15',
      endExclusive: '2026-12-16',
    });
    expect(formatCalendarDaysLabel(days)).toBe('December 15, 2026');
  });
});

describe('eventDisplayDays', () => {
  it('reads a timed multi-day event in its zone', () => {
    // Apr 18, 9:00 AM EDT → Apr 20, 9:00 PM EDT (Apr 21 01:00Z).
    expect(eventDisplayDays('2027-04-18T13:00:00.000Z', '2027-04-21T01:00:00.000Z', NY)).toEqual({
      start: { year: 2027, month: 4, day: 18 },
      end: { year: 2027, month: 4, day: 20 },
    });
    expect(formatEventDateRange('2027-04-18T13:00:00.000Z', '2027-04-21T01:00:00.000Z', NY)).toBe(
      'April 18, 2027 – April 20, 2027'
    );
  });

  it('uses each day’s own offset across a DST change', () => {
    // Nov 7, 2027 (EDT ends 2 AM): 6:00–8:30 PM EST is 23:00Z → 01:30Z.
    expect(formatEventDateRange('2027-11-07T23:00:00.000Z', '2027-11-08T01:30:00.000Z', NY)).toBe(
      'November 7, 2027'
    );
    // Mar 14, 2027 (EDT starts 2 AM): 8:00–11:30 PM EDT is 00:00Z → 03:30Z on the 15th.
    expect(formatEventDateRange('2027-03-15T00:00:00.000Z', '2027-03-15T03:30:00.000Z', NY)).toBe(
      'March 14, 2027'
    );
    // Saturday 9 AM EST → Monday 5 PM EDT across the March change.
    expect(formatEventDateRange('2027-03-13T14:00:00.000Z', '2027-03-15T21:00:00.000Z', NY)).toBe(
      'March 13, 2027 – March 15, 2027'
    );
  });

  it('reads a zone east of UTC on its own day', () => {
    // Apr 18, 8:00 AM → 6:00 PM NZST, stored on the UTC 17th and 18th.
    expect(
      formatEventDateRange('2027-04-17T20:00:00.000Z', '2027-04-18T06:00:00.000Z', 'Pacific/Auckland')
    ).toBe('April 18, 2027');
  });

  it('keeps date-only rows (both ends at midnight UTC) on their UTC day', () => {
    // Event Details stores April 18–20 as midnight UTC; in New York those
    // instants are the evenings of the 17th and 19th.
    const start = '2027-04-18T00:00:00.000Z';
    const end = '2027-04-20T00:00:00.000Z';
    expect(formatEventDateRange(start, end, NY)).toBe('April 18, 2027 – April 20, 2027');
    expect(formatEventBarDates(start, end, NY)).toBe('Apr 18–20');
    expect(
      eventCalendarDays({ startDate: new Date(start), endDate: new Date(end), timezone: NY })
    ).toEqual({ start: '2027-04-18', endInclusive: '2027-04-20', endExclusive: '2027-04-21' });
  });

  it('reads the zone when only one end sits at midnight UTC', () => {
    // Dec 15, 7:00 PM EST is exactly midnight UTC on the 16th.
    expect(formatEventDateRange('2026-12-16T00:00:00.000Z', '2026-12-16T02:00:00.000Z', NY)).toBe(
      'December 15, 2026'
    );
  });

  it('falls back to the UTC day for an empty or invalid zone', () => {
    expect(formatEventDateRange(SOCIAL_START, SOCIAL_END, 'Not/AZone')).toBe(
      'December 15, 2026 – December 16, 2026'
    );
    expect(formatEventDateRange(SOCIAL_START, SOCIAL_END, null)).toBe(
      'December 15, 2026 – December 16, 2026'
    );
  });

  it('never ends before it starts, and treats a missing end as the start', () => {
    expect(formatEventDateRange('2027-04-21T12:00:00.000Z', '2027-04-01T12:00:00.000Z', NY)).toBe(
      'April 21, 2027'
    );
    expect(formatEventDateRange(SOCIAL_START, null, NY)).toBe('December 15, 2026');
    expect(formatEventDateRange(SOCIAL_START, 'not a date', NY)).toBe('December 15, 2026');
  });

  it('returns null for an unparseable start', () => {
    expect(eventDisplayDays('not a date', SOCIAL_END, NY)).toBeNull();
    expect(formatEventDateRange('not a date', SOCIAL_END, NY)).toBeNull();
  });
});
