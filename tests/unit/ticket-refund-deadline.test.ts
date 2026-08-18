/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REFUND_DEADLINE_GENERIC_LABEL,
  REFUND_DEADLINE_TOKEN,
  calendarDateInTimeZone,
  computeTicketRefundTransferDeadline,
  formatCalendarDateIso,
  formatCalendarDateLong,
  formatOrganizerTransferCutoffLabel,
  formatTicketRefundTransferDeadline,
  substituteRefundDeadlineToken,
  endOfDayInTimeZone,
  refundTransferDeadlineInstant,
  subtractOneWeek,
  unpublishedLegalTemplateTokenError,
  unresolvedLegalTemplateTokens,
} from '@/lib/ticket-refund-deadline';

describe('ticket refund/transfer deadline (#1129)', () => {
  it('subtracts one week from an ordinary mid-month start date', () => {
    // 15 March 2026 09:00 America/New_York = 2026-03-15T13:00:00.000Z;
    // one week earlier is 8 March 2026.
    const start = new Date('2026-03-15T13:00:00.000Z');
    const deadline = computeTicketRefundTransferDeadline(
      start,
      'America/New_York'
    );
    expect(deadline).toEqual({ year: 2026, month: 3, day: 8 });
    expect(formatCalendarDateLong(deadline!)).toBe('March 8, 2026');
    expect(formatCalendarDateIso(deadline!)).toBe('2026-03-08');
    expect(formatTicketRefundTransferDeadline(start, 'America/New_York')).toBe(
      'March 8, 2026'
    );
  });

  it('crosses a month boundary into a short month', () => {
    // 3 March 2026 minus 7 days = 24 February 2026 (28-day February).
    const start = new Date('2026-03-03T17:00:00.000Z');
    const deadline = computeTicketRefundTransferDeadline(
      start,
      'America/New_York'
    );
    expect(deadline).toEqual({ year: 2026, month: 2, day: 24 });
    expect(formatCalendarDateLong(deadline!)).toBe('February 24, 2026');
  });

  it('counts the leap day when crossing February of a leap year', () => {
    // 5 March 2024 minus 7 days spans 29 February = 27 February 2024.
    const start = new Date('2024-03-05T17:00:00.000Z');
    const deadline = computeTicketRefundTransferDeadline(
      start,
      'America/New_York'
    );
    expect(deadline).toEqual({ year: 2024, month: 2, day: 27 });
    expect(formatCalendarDateLong(deadline!)).toBe('February 27, 2024');
    // The same calendar day in a non-leap year lands one day earlier.
    expect(
      computeTicketRefundTransferDeadline(
        new Date('2026-03-05T17:00:00.000Z'),
        'America/New_York'
      )
    ).toEqual({ year: 2026, month: 2, day: 26 });
  });

  it('uses the event timezone calendar day, not the UTC date of the instant', () => {
    // 2026-03-16T03:00:00.000Z is 15 March 23:00 in America/New_York (EDT, UTC-4)
    // and 16 March 03:00 in UTC. The NY deadline must be 15 February, not 16.
    const instant = new Date('2026-03-16T03:00:00.000Z');
    expect(calendarDateInTimeZone(instant, 'America/New_York')).toEqual({
      year: 2026,
      month: 3,
      day: 15,
    });
    expect(calendarDateInTimeZone(instant, 'UTC')).toEqual({
      year: 2026,
      month: 3,
      day: 16,
    });
    expect(
      computeTicketRefundTransferDeadline(instant, 'America/New_York')
    ).toEqual({ year: 2026, month: 3, day: 8 });
    expect(computeTicketRefundTransferDeadline(instant, 'UTC')).toEqual({
      year: 2026,
      month: 3,
      day: 9,
    });
    expect(
      formatTicketRefundTransferDeadline(instant, 'America/New_York')
    ).toBe('March 8, 2026');
    expect(formatTicketRefundTransferDeadline(instant, 'UTC')).toBe(
      'March 9, 2026'
    );
  });

  it('rolls back across the year boundary', () => {
    // 4 January 2027 minus 7 days = 28 December 2026.
    const start = new Date('2027-01-04T17:00:00.000Z');
    const deadline = computeTicketRefundTransferDeadline(
      start,
      'America/New_York'
    );
    expect(deadline).toEqual({ year: 2026, month: 12, day: 28 });
    expect(formatCalendarDateLong(deadline!)).toBe('December 28, 2026');
  });

  it('returns null for an invalid instant or timezone', () => {
    expect(
      computeTicketRefundTransferDeadline('not-a-date', 'America/New_York')
    ).toBeNull();
    expect(
      computeTicketRefundTransferDeadline(
        new Date('2026-03-15T13:00:00.000Z'),
        'Not/A_Zone'
      )
    ).toBeNull();
  });
});

describe('subtractOneWeek', () => {
  it('subtracts exactly seven days across month and year boundaries', () => {
    expect(subtractOneWeek({ year: 2026, month: 3, day: 31 })).toEqual({
      year: 2026,
      month: 3,
      day: 24,
    });
    expect(subtractOneWeek({ year: 2026, month: 3, day: 1 })).toEqual({
      year: 2026,
      month: 2,
      day: 22,
    });
    expect(subtractOneWeek({ year: 2027, month: 1, day: 1 })).toEqual({
      year: 2026,
      month: 12,
      day: 25,
    });
  });
});

describe('{{REFUND_DEADLINE}} substitution and publish guard (#1129 / #1112)', () => {
  it('substitutes the computed date and leaves surrounding prose intact', () => {
    const body =
      'Transfers are free until ' +
      REFUND_DEADLINE_TOKEN +
      '. After that date tickets are non-refundable.';
    expect(substituteRefundDeadlineToken(body, 'February 15, 2026')).toBe(
      'Transfers are free until February 15, 2026. After that date tickets are non-refundable.'
    );
  });

  it('falls back to generic wording when the date cannot be resolved at render', () => {
    expect(
      substituteRefundDeadlineToken(
        `Deadline: ${REFUND_DEADLINE_TOKEN}`,
        null
      )
    ).toBe(`Deadline: ${REFUND_DEADLINE_GENERIC_LABEL}`);
  });

  it('treats a resolved REFUND_DEADLINE token as publishable', () => {
    const body = `Refunds close on ${REFUND_DEADLINE_TOKEN}.`;
    expect(
      unresolvedLegalTemplateTokens(body, {
        REFUND_DEADLINE: 'February 15, 2026',
      })
    ).toEqual([]);
    expect(
      unpublishedLegalTemplateTokenError(body, {
        REFUND_DEADLINE: 'February 15, 2026',
      })
    ).toBeUndefined();
  });

  it('rejects publish when REFUND_DEADLINE cannot resolve or an unknown token remains', () => {
    const withDeadline = `Refunds close on ${REFUND_DEADLINE_TOKEN}.`;
    expect(
      unresolvedLegalTemplateTokens(withDeadline, { REFUND_DEADLINE: null })
    ).toEqual(['REFUND_DEADLINE']);
    expect(
      unpublishedLegalTemplateTokenError(withDeadline, {})
    ).toMatch(/Unsubstituted template tokens cannot be published/);

    const unknown = 'Contact {{ORGANISATION_NAME}} before {{REFUND_DEADLINE}}.';
    expect(
      unresolvedLegalTemplateTokens(unknown, {
        REFUND_DEADLINE: 'February 15, 2026',
      })
    ).toEqual(['ORGANISATION_NAME']);
  });
});

describe('attendee-facing refund copy (#1129)', () => {
  it('states the computed one-week rule in the refunds template, not a calendar date', () => {
    const source = readFileSync(
      resolve('src/app/(public)/refunds/page.tsx'),
      'utf8'
    );
    expect(source).toContain('one week before the Event start date');
    expect(source).not.toMatch(/February 27|Feb 27|2026-02-27|02\/27/);
    expect(source).not.toContain('[TRANSFER DEADLINE]');
    expect(source).not.toContain('[REFUND CUTOFF BEFORE EVENT]');
  });
});

describe('deadline as an enforceable instant (#1129)', () => {
  it('runs to the END of the deadline day in the event timezone, not its midnight', () => {
    // Event 27 March 2026 in New York -> deadline day 20 March.
    // 20 March 2026 23:59:59.999 EDT (UTC-4) = 2026-03-21T03:59:59.999Z.
    const instant = refundTransferDeadlineInstant(
      new Date('2026-03-27T13:00:00.000Z'),
      'America/New_York'
    );
    expect(instant?.toISOString()).toBe('2026-03-21T03:59:59.999Z');

    // Midnight-boundary semantics would have silently cost attendees a day:
    // an attendee acting at 10am on 20 March must still be inside the window.
    const tenAmOnDeadlineDay = new Date('2026-03-20T14:00:00.000Z');
    expect(instant!.getTime()).toBeGreaterThan(tenAmOnDeadlineDay.getTime());
  });

  it('resolves the local end-of-day correctly on either side of a DST change', () => {
    // US DST began 8 March 2026. A deadline day before the change is UTC-5,
    // after it is UTC-4; a single fixed offset would be wrong for one of them.
    expect(
      endOfDayInTimeZone({ year: 2026, month: 3, day: 1 }, 'America/New_York')
        ?.toISOString()
    ).toBe('2026-03-02T04:59:59.999Z');
    expect(
      endOfDayInTimeZone({ year: 2026, month: 3, day: 20 }, 'America/New_York')
        ?.toISOString()
    ).toBe('2026-03-21T03:59:59.999Z');
  });

  it('formats the organizer cutoff from refundTransferDeadlineInstant in a non-UTC zone', () => {
    const start = new Date('2026-09-15T16:00:00.000Z');
    const zone = 'America/Los_Angeles';
    const enforced = refundTransferDeadlineInstant(start, zone);
    expect(enforced).not.toBeNull();
    const label = formatOrganizerTransferCutoffLabel(enforced!, zone);
    expect(label).toContain('September 8, 2026');
    expect(label).not.toContain('September 9, 2026');
    expect(label).toMatch(/PDT|GMT-7|UTC-7/);
  });

  it('matches the date shown to attendees', () => {
    const start = new Date('2026-03-27T13:00:00.000Z');
    const zone = 'America/New_York';
    const shown = formatTicketRefundTransferDeadline(start, zone);
    const enforced = refundTransferDeadlineInstant(start, zone);
    // The enforced instant must fall on the very calendar day advertised.
    expect(calendarDateInTimeZone(enforced!, zone)).toEqual(
      computeTicketRefundTransferDeadline(start, zone)
    );
    expect(shown).toBe('March 20, 2026');
  });

  it('returns null for an unusable timezone', () => {
    expect(
      refundTransferDeadlineInstant(
        new Date('2026-03-27T13:00:00.000Z'),
        'Not/A_Zone'
      )
    ).toBeNull();
    expect(
      endOfDayInTimeZone({ year: 2026, month: 3, day: 20 }, 'Not/A_Zone')
    ).toBeNull();
  });

  it('does not remap two-digit years into the 1900s', () => {
    // Date.UTC(99, ...) means 1999; the helper must preserve year 99.
    expect(subtractOneWeek({ year: 99, month: 1, day: 8 })).toEqual({
      year: 99,
      month: 1,
      day: 1,
    });
  });
});

describe('offset resolution that needs the second pass (#1129 follow-up)', () => {
  it('resolves end-of-day across an onset that the first guess lands the wrong side of', () => {
    // Egypt moves GMT+2 -> GMT+3 at 2026-04-23T22:00Z. The naive first guess
    // (23:59:59.999 read as UTC) falls AFTER that onset and yields +3, which
    // would return 20:59:59.999Z — still 22:59 local, an hour short. Only the
    // second resolution pass produces the correct instant.
    //
    // tzdata dependency: 21:59:59.999Z is the second-pass result only on
    // tzdata that carries that 2026-04-23T22:00Z onset. On tzdata that treats
    // Africa/Cairo as fixed +2, the one-pass guess already yields
    // 21:59:59.999Z and this test no longer exercises the second pass.
    expect(
      endOfDayInTimeZone({ year: 2026, month: 4, day: 23 }, 'Africa/Cairo')
        ?.toISOString()
    ).toBe('2026-04-23T21:59:59.999Z');
  });

  it('keeps the resolved instant on the requested local calendar day', () => {
    const resolved = endOfDayInTimeZone(
      { year: 2026, month: 4, day: 23 },
      'Africa/Cairo'
    );
    expect(calendarDateInTimeZone(resolved!, 'Africa/Cairo')).toEqual({
      year: 2026,
      month: 4,
      day: 23,
    });
    // A calendar-day assertion alone is vacuous for the second pass: the
    // first-guess instant 20:59:59.999Z is still 23 April in Cairo at +2
    // and at +3. The local clock must be 23:59:59, which only the second
    // pass produces (first pass lands at 22:59:59).
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(resolved!);
    const clock = ['hour', 'minute', 'second']
      .map((type) => parts.find((part) => part.type === type)?.value)
      .join(':');
    expect(clock).toBe('23:59:59');
  });
});
