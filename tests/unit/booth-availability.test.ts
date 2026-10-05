/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  countAvailableForAssignment,
  effectiveBoothStatus,
  isSellableBoothStatus,
} from '@/lib/booth-availability';

describe('booth availability (#992 RETIRED)', () => {
  const now = new Date('2026-08-29T12:00:00.000Z');

  it('treats RETIRED as not sellable inventory', () => {
    expect(isSellableBoothStatus('RETIRED')).toBe(false);
    expect(isSellableBoothStatus('AVAILABLE')).toBe(true);
    expect(isSellableBoothStatus('BLOCKED')).toBe(true);
  });

  it('excludes RETIRED from available-for-assignment counts', () => {
    const booths = [
      { status: 'AVAILABLE' },
      { status: 'AVAILABLE' },
      { status: 'BLOCKED' },
      { status: 'RETIRED' },
      { status: 'RETIRED' },
      { status: 'ASSIGNED' },
    ];
    expect(countAvailableForAssignment(booths, now)).toEqual({
      available: 2,
      total: 4,
    });
  });

  it('does not count an expired hold on a RETIRED booth as available', () => {
    const booths = [
      {
        status: 'RETIRED',
        heldUntil: new Date('2026-08-01T00:00:00.000Z'),
      },
      { status: 'HELD', heldUntil: new Date('2026-08-01T00:00:00.000Z') },
    ];
    expect(effectiveBoothStatus(booths[0]!, now)).toBe('RETIRED');
    expect(countAvailableForAssignment(booths, now)).toEqual({
      available: 1,
      total: 1,
    });
  });
});
