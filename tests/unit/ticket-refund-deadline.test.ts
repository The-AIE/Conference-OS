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
  formatTicketRefundTransferDeadline,
  substituteRefundDeadlineToken,
  subtractOneWeek,
  unpublishedLegalTemplateTokenError,
  unresolvedLegalTemplateTokens,
} from '@/lib/ticket-refund-deadline';

describe('ticket refund/transfer deadline (#1129)', () => {
  it('subtracts one week from an ordinary mid-month start date', () => {
    // 15 March 2026 09:00 America/New_York = 2026-03-15T13:00:00.000Z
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
