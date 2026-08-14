/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { toDateTimeLocalValue } from '../../src/lib/format-time';
import {
  countActiveSignups,
  formatSlotSummary,
  isActiveSignupStatus,
  isNeedFull,
  parseVolunteerNeedInput,
  parseVolunteerSignupInput,
} from '../../src/lib/volunteers-core';

describe('isActiveSignupStatus / countActiveSignups', () => {
  it('treats SIGNED_UP and CONFIRMED as active', () => {
    expect(isActiveSignupStatus('SIGNED_UP')).toBe(true);
    expect(isActiveSignupStatus('CONFIRMED')).toBe(true);
    expect(isActiveSignupStatus('CANCELLED')).toBe(false);
  });

  it('counts only active statuses', () => {
    expect(
      countActiveSignups([
        { status: 'SIGNED_UP' },
        { status: 'CONFIRMED' },
        { status: 'CANCELLED' },
        { status: 'SIGNED_UP' },
      ])
    ).toBe(3);
  });
});

describe('formatSlotSummary / isNeedFull', () => {
  it('formats open-ended and capped needs', () => {
    expect(formatSlotSummary(0, null)).toBe('0 signed up');
    expect(formatSlotSummary(1, null)).toBe('1 signed up');
    expect(formatSlotSummary(3, 5)).toBe('3 / 5 filled');
  });

  it('detects full only when slotsNeeded is set', () => {
    expect(isNeedFull(5, null)).toBe(false);
    expect(isNeedFull(4, 5)).toBe(false);
    expect(isNeedFull(5, 5)).toBe(true);
    expect(isNeedFull(6, 5)).toBe(true);
  });
});

describe('parseVolunteerNeedInput', () => {
  it('accepts a minimal valid need', () => {
    const result = parseVolunteerNeedInput({ title: '  Registration desk  ' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      title: 'Registration desk',
      description: null,
      slotsNeeded: null,
      location: null,
      isPublished: true,
      displayOrder: 0,
    });
  });

  it('rejects empty title and inverted times', () => {
    expect(parseVolunteerNeedInput({ title: '  ' }).ok).toBe(false);
    const inverted = parseVolunteerNeedInput({
      title: 'AV',
      startTime: '2026-08-01T12:00',
      endTime: '2026-08-01T10:00',
    });
    expect(inverted.ok).toBe(false);
    if (inverted.ok) return;
    expect(inverted.error).toMatch(/end time/i);
  });

  it('rejects non-positive slots', () => {
    expect(
      parseVolunteerNeedInput({ title: 'Help', slotsNeeded: 0 }).ok
    ).toBe(false);
    expect(
      parseVolunteerNeedInput({ title: 'Help', slotsNeeded: 1.5 }).ok
    ).toBe(false);
  });

  it('parses optional fields', () => {
    const result = parseVolunteerNeedInput({
      title: 'Stage crew',
      description: 'Load-in',
      slotsNeeded: 4,
      location: 'Main hall',
      startTime: '2026-08-01T09:00:00.000Z',
      endTime: '2026-08-01T17:00:00.000Z',
      displayOrder: 2,
      isPublished: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.slotsNeeded).toBe(4);
    expect(result.value.isPublished).toBe(false);
    expect(result.value.startTime).toBeInstanceOf(Date);
    expect(result.value.endTime).toBeInstanceOf(Date);
  });
});

describe('parseVolunteerSignupInput', () => {
  it('normalizes email and trims fields', () => {
    const result = parseVolunteerSignupInput({
      needId: ' need_1 ',
      name: ' Ada Lovelace ',
      email: 'Ada@Example.COM',
      phone: ' 555-0100 ',
      notes: ' mornings ',
      recordingRelease: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '555-0100',
      notes: 'mornings',
      recordingRelease: true,
    });
  });

  it('rejects missing need, short name, and bad email', () => {
    expect(
      parseVolunteerSignupInput({
        needId: '',
        name: 'Ada',
        email: 'ada@example.com',
      }).ok
    ).toBe(false);
    expect(
      parseVolunteerSignupInput({
        needId: 'n1',
        name: 'A',
        email: 'ada@example.com',
      }).ok
    ).toBe(false);
    expect(
      parseVolunteerSignupInput({
        needId: 'n1',
        name: 'Ada',
        email: 'not-an-email',
      }).ok
    ).toBe(false);
  });
});

describe('toDateTimeLocalValue', () => {
  it('returns empty for null/invalid and formats valid dates', () => {
    expect(toDateTimeLocalValue(null)).toBe('');
    expect(toDateTimeLocalValue('not-a-date')).toBe('');
    const d = new Date(2026, 7, 1, 9, 30);
    expect(toDateTimeLocalValue(d)).toBe('2026-08-01T09:30');
  });
});
