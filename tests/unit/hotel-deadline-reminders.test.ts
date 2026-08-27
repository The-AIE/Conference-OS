/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HOTEL_DEADLINE_REMINDER_DAYS_BEFORE,
  buildHotelDeadlineReminderBodies,
  buildHotelDeadlineReminderSubject,
  getHotelsDueForReminder,
  isHotelDueForReminder,
  resolveHotelReminderDaysBefore,
} from '@/lib/hotel-deadline-reminders';
import type { EventTravelContent, TravelHotelBlock } from '@/lib/event-travel-content';

function hotel(overrides: Partial<TravelHotelBlock> & { id: string }): TravelHotelBlock {
  return {
    name: `Hotel ${overrides.id}`,
    rate: null,
    bookingDeadline: null,
    bookingUrl: null,
    address: null,
    notes: null,
    ...overrides,
  };
}

describe('resolveHotelReminderDaysBefore', () => {
  it('defaults when override and env are both unset', () => {
    expect(resolveHotelReminderDaysBefore(undefined, undefined)).toBe(
      DEFAULT_HOTEL_DEADLINE_REMINDER_DAYS_BEFORE
    );
  });

  it('prefers a valid explicit override over env', () => {
    expect(resolveHotelReminderDaysBefore(3, '10')).toBe(3);
  });

  it('falls back to env when override is invalid', () => {
    expect(resolveHotelReminderDaysBefore(-1, '5')).toBe(5);
    expect(resolveHotelReminderDaysBefore(0, '5')).toBe(5);
  });

  it('clamps to the [1, 90] range', () => {
    expect(resolveHotelReminderDaysBefore(500, undefined)).toBe(90);
  });
});

describe('isHotelDueForReminder', () => {
  const NOW = new Date('2026-08-27T13:00:00Z');

  it('matches when the deadline is exactly N calendar days ahead', () => {
    // 2026-08-27 + 7 days = 2026-09-03
    expect(
      isHotelDueForReminder({ bookingDeadline: '2026-09-03' }, NOW, 7)
    ).toBe(true);
  });

  it('does not match one day off in either direction', () => {
    expect(
      isHotelDueForReminder({ bookingDeadline: '2026-09-02' }, NOW, 7)
    ).toBe(false);
    expect(
      isHotelDueForReminder({ bookingDeadline: '2026-09-04' }, NOW, 7)
    ).toBe(false);
  });

  it('ignores time-of-day — only the calendar date matters', () => {
    const lateNow = new Date('2026-08-27T23:59:59Z');
    expect(
      isHotelDueForReminder({ bookingDeadline: '2026-09-03' }, lateNow, 7)
    ).toBe(true);
  });

  it('never matches a hotel with no deadline', () => {
    expect(isHotelDueForReminder({ bookingDeadline: null }, NOW, 7)).toBe(false);
  });

  it('never matches an invalid deadline string', () => {
    expect(
      isHotelDueForReminder({ bookingDeadline: 'not-a-date' }, NOW, 7)
    ).toBe(false);
  });
});

describe('getHotelsDueForReminder', () => {
  const NOW = new Date('2026-08-27T00:00:00Z');

  it('returns only the hotels whose deadline matches today, preserving the others', () => {
    const content: EventTravelContent = {
      hotels: [
        hotel({ id: 'due', bookingDeadline: '2026-09-03' }), // +7d
        hotel({ id: 'not-due', bookingDeadline: '2026-09-10' }), // +14d
        hotel({ id: 'no-deadline', bookingDeadline: null }),
      ],
      transitInfo: null,
    };
    const due = getHotelsDueForReminder(content, NOW, 7);
    expect(due.map((h) => h.id)).toEqual(['due']);
  });

  it('returns an empty array when nothing matches', () => {
    const content: EventTravelContent = {
      hotels: [hotel({ id: 'a', bookingDeadline: '2026-12-25' })],
      transitInfo: null,
    };
    expect(getHotelsDueForReminder(content, NOW, 7)).toEqual([]);
  });
});

describe('buildHotelDeadlineReminderSubject', () => {
  it('pluralizes days correctly', () => {
    expect(
      buildHotelDeadlineReminderSubject({
        hotelName: 'Marriott',
        eventName: 'DevConf',
        daysBefore: 1,
      })
    ).toBe('1 day left to book: Marriott · DevConf');
    expect(
      buildHotelDeadlineReminderSubject({
        hotelName: 'Marriott',
        eventName: 'DevConf',
        daysBefore: 7,
      })
    ).toBe('7 days left to book: Marriott · DevConf');
  });
});

describe('buildHotelDeadlineReminderBodies', () => {
  it('includes the rate, formatted deadline, and booking link in both html and text', () => {
    const { html, text } = buildHotelDeadlineReminderBodies({
      attendeeName: 'Ada Lovelace',
      hotelName: 'Marriott Marquis',
      rate: '$189/night',
      bookingDeadline: '2026-09-30',
      bookingUrl: 'https://example.com/book',
      eventName: 'DevConf',
      eventSlug: 'devconf',
      daysBefore: 7,
    });
    expect(text).toContain('Ada Lovelace');
    expect(text).toContain('Marriott Marquis');
    expect(text).toContain('$189/night');
    expect(text).toContain('https://example.com/book');
    expect(text).toContain('Sep 30, 2026');
    expect(html).toContain('Marriott Marquis');
    expect(html).toContain('https://example.com/book');
    // Attendee-controlled name is escaped in the HTML leg.
    expect(html).not.toContain('<script>');
  });

  it('falls back to the travel page link when no bookingUrl is set', () => {
    const { text } = buildHotelDeadlineReminderBodies({
      attendeeName: 'Ada',
      hotelName: 'Overflow Inn',
      rate: null,
      bookingDeadline: '2026-09-30',
      bookingUrl: null,
      eventName: 'DevConf',
      eventSlug: 'devconf',
      daysBefore: 7,
      baseUrl: 'https://conf.example.com',
    });
    expect(text).toContain('https://conf.example.com/events/devconf#travel-heading');
  });

  it('escapes an attendee name containing HTML so it cannot inject markup', () => {
    const { html } = buildHotelDeadlineReminderBodies({
      attendeeName: '<img src=x onerror=alert(1)>',
      hotelName: 'Overflow Inn',
      rate: null,
      bookingDeadline: '2026-09-30',
      bookingUrl: null,
      eventName: 'DevConf',
      eventSlug: 'devconf',
      daysBefore: 7,
    });
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img');
  });
});
