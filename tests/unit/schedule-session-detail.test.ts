/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  sessionDayKey,
  sessionDayLabel,
} from '../../src/app/(public)/events/[eventSlug]/schedule/session-detail';

describe('schedule session day formatting', () => {
  it('uses the event timezone for breadcrumb labels and anchors', () => {
    const startTime = '2027-03-22T02:30:00.000Z';

    expect(sessionDayKey(startTime, 'America/New_York')).toBe('2027-03-21');
    expect(sessionDayLabel(startTime, 'America/New_York')).toBe('Sunday, March 21');
  });
});
