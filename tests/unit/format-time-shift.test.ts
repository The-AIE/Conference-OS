/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { tzShiftRange } from '@/lib/format-time';

describe('tzShiftRange', () => {
  it('formats same-day shifts without repeating the full date or seconds', () => {
    // 2027-06-15 11:30–15:00 America/New_York
    const start = new Date('2027-06-15T15:30:00.000Z');
    const end = new Date('2027-06-15T19:00:00.000Z');
    const label = tzShiftRange(start, end, 'America/New_York');
    expect(label).toBe('Jun 15, 2027 · 11:30 AM – 3:00 PM');
    // No seconds, no second full date dump
    expect(label).not.toMatch(/:\d{2}:\d{2}/);
    expect(label).not.toContain(', 11:30:00');
  });

  it('returns null when start is missing', () => {
    expect(tzShiftRange(null, null, 'America/New_York')).toBeNull();
  });
});
