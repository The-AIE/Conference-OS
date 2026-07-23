/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  allTimesInZoneLabel,
  timezoneAbbreviation,
  tzTime,
  tzTimeWithZone,
} from '@/lib/format-time';

describe('format-time timezone helpers', () => {
  // 2027-06-15 19:15 UTC = 3:15 PM EDT in America/New_York
  const summerAfternoon = '2027-06-15T19:15:00.000Z';

  it('formats bare clock times in the event zone', () => {
    expect(tzTime(summerAfternoon, 'America/New_York')).toBe('3:15 PM');
  });

  it('appends a short timezone abbreviation', () => {
    expect(timezoneAbbreviation(summerAfternoon, 'America/New_York')).toMatch(
      /^E[DS]T$/
    );
    expect(tzTimeWithZone(summerAfternoon, 'America/New_York')).toMatch(
      /^3:15 PM E[DS]T$/
    );
  });

  it('labels surfaces with the event zone', () => {
    expect(allTimesInZoneLabel('America/New_York', summerAfternoon)).toMatch(
      /^All times E[DS]T$/
    );
  });
});
