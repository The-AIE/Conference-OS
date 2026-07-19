/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  effectiveScheduleStatus,
  isSchedulePublished,
} from '@/lib/schedule-visibility';

describe('schedule visibility', () => {
  it('keeps legacy events public when the additive state is null', () => {
    expect(isSchedulePublished(null)).toBe(true);
    expect(isSchedulePublished(undefined)).toBe(true);
    expect(effectiveScheduleStatus(null)).toBe('PUBLISHED');
  });

  it('only hides schedules explicitly returned to draft', () => {
    expect(isSchedulePublished('DRAFT')).toBe(false);
    expect(effectiveScheduleStatus('DRAFT')).toBe('DRAFT');
    expect(isSchedulePublished('PUBLISHED')).toBe(true);
  });
});
