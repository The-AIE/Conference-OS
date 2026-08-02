/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  isValidCalendarDateString,
  parseMilestoneInput,
  parseProjectInput,
  parseTaskInput,
} from '../../src/lib/project-task-forms';

describe('parseProjectInput', () => {
  it('trims name and normalizes blank optional fields to null', () => {
    const parsed = parseProjectInput({ name: '  Conference Production  ', description: '   ' });
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: 'Conference Production',
        description: null,
        color: null,
        templateId: null,
      },
    });
  });

  it('rejects an empty name', () => {
    const parsed = parseProjectInput({ name: '   ' });
    expect(parsed.ok).toBe(false);
  });

  it('rejects a name over the length cap', () => {
    const parsed = parseProjectInput({ name: 'x'.repeat(161) });
    expect(parsed.ok).toBe(false);
  });
});

describe('parseTaskInput', () => {
  it('applies TODO/MEDIUM defaults when status/priority are omitted', () => {
    const parsed = parseTaskInput({ title: 'Book the venue' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.status).toBe('TODO');
    expect(parsed.value.priority).toBe('MEDIUM');
    expect(parsed.value.assigneeClerkId).toBeNull();
    expect(parsed.value.tags).toEqual([]);
  });

  it('rejects an empty title', () => {
    expect(parseTaskInput({ title: '' }).ok).toBe(false);
  });

  it('rejects an invalid date string for startAt/dueAt', () => {
    expect(parseTaskInput({ title: 'x', dueAt: 'not-a-date' }).ok).toBe(false);
  });

  it('rejects a bare number string that Date() would otherwise parse loosely', () => {
    // new Date("0") parses as Jan 1 2000 — not the intended input shape at
    // all. Only YYYY-MM-DD or a full ISO datetime should be accepted.
    expect(parseTaskInput({ title: 'x', dueAt: '0' }).ok).toBe(false);
  });

  it('rejects a calendar-impossible date instead of letting it roll into the next month', () => {
    // new Date("2027-02-30") silently normalizes to March 2 — reject it
    // outright instead.
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-30' }).ok).toBe(false);
  });

  it('accepts a real leap-day date, rejects the same day in a non-leap year', () => {
    expect(parseTaskInput({ title: 'x', dueAt: '2028-02-29' }).ok).toBe(true);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-29' }).ok).toBe(false);
  });

  it('accepts a genuinely valid two-digit year instead of misreading it as 19xx', () => {
    // A third cross-vendor review round caught that Date.UTC(year, ...)
    // special-cases a two-digit year as 1900+year, so a real "0099" date
    // round-tripped to the WRONG year (1999) and was rejected.
    expect(parseTaskInput({ title: 'x', dueAt: '0099-01-01' }).ok).toBe(true);
    expect(parseTaskInput({ title: 'x', dueAt: '0099-01-01T00:00:00Z' }).ok).toBe(true);
  });

  it('round-trips full ISO datetimes too, not just the date-only form', () => {
    // A second cross-vendor review round found the ISO-datetime branch
    // still accepted these three by only checking `new Date(v)` didn't
    // return NaN, without round-tripping the individual components the
    // same way the date-only branch already did.
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-29T00:00:00Z' }).ok).toBe(false);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-30T00:00:00Z' }).ok).toBe(false);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-01-01T24:00:00Z' }).ok).toBe(false);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-01-01T12:30:00Z' }).ok).toBe(true);
  });

  it('rejects an invalid month in a full ISO datetime', () => {
    expect(parseTaskInput({ title: 'x', dueAt: '2027-13-01T00:00:00Z' }).ok).toBe(false);
  });

  it('clears a BLOCKED reason when the parsed status is not BLOCKED', () => {
    const parsed = parseTaskInput({ title: 'x', status: 'TODO', blockedReason: 'stale' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.blockedReason).toBeNull();
  });

  it('keeps a trimmed BLOCKED reason when the parsed status is BLOCKED', () => {
    const parsed = parseTaskInput({
      title: 'x',
      status: 'BLOCKED',
      blockedReason: '  waiting on venue  ',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.blockedReason).toBe('waiting on venue');
  });

  it('parses valid ISO date strings into Date objects', () => {
    const parsed = parseTaskInput({ title: 'x', dueAt: '2027-03-01' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.dueAt).toBeInstanceOf(Date);
  });
});

describe('parseMilestoneInput', () => {
  it('rejects impossible milestone calendar dates', () => {
    expect(isValidCalendarDateString('2027-02-30')).toBe(false);
    expect(parseMilestoneInput({ name: 'Launch', dueAt: '2027-02-30' }).ok).toBe(
      false
    );
  });
});
