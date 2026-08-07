/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { scoreDemoEventSponsorCompleteness } from '@/lib/demo-mode';

describe('scoreDemoEventSponsorCompleteness (#1116)', () => {
  const now = new Date('2026-08-06T12:00:00.000Z');
  const futureStart = new Date('2027-06-15T12:00:00.000Z');
  const futureEnd = new Date('2027-06-16T20:00:00.000Z');
  const pastStart = new Date('2024-01-01T12:00:00.000Z');
  const pastEnd = new Date('2024-01-02T20:00:00.000Z');

  it('prefers upcoming paid presenting sponsors with benefits over past sparse ones', () => {
    const presenting = scoreDemoEventSponsorCompleteness({
      paid: true,
      boothNumber: 'P1',
      benefitStatusCount: 8,
      tierDisplayOrder: 0,
      tierName: 'Presenting',
      eventStartDate: futureStart,
      eventEndDate: futureEnd,
      now,
    });
    const pastCommunity = scoreDemoEventSponsorCompleteness({
      paid: false,
      boothNumber: null,
      benefitStatusCount: 0,
      tierDisplayOrder: 30,
      tierName: 'Community',
      eventStartDate: pastStart,
      eventEndDate: pastEnd,
      now,
    });
    expect(presenting).toBeGreaterThan(pastCommunity);
  });
});
