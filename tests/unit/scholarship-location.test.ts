/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  OUTSIDE_US,
  SCHOLARSHIP_LOCATION_CODES,
  SCHOLARSHIP_LOCATION_OPTIONS,
  US_STATES,
  isScholarshipLocation,
  scholarshipLocationLabel,
} from '@/lib/scholarship-location';

describe('scholarship location options', () => {
  it('covers the 50 states, DC and the five inhabited territories, plus outside the US', () => {
    expect(US_STATES).toHaveLength(56);
    expect(new Set(US_STATES.map((s) => s.code)).size).toBe(56);
    expect(SCHOLARSHIP_LOCATION_OPTIONS).toHaveLength(57);
    expect(SCHOLARSHIP_LOCATION_CODES.at(-1)).toBe(OUTSIDE_US);
    for (const code of ['DC', 'PR', 'GU', 'VI', 'AS', 'MP']) {
      expect(isScholarshipLocation(code)).toBe(true);
    }
    expect(scholarshipLocationLabel('VI')).toBe('U.S. Virgin Islands');
    expect(scholarshipLocationLabel('MP')).toBe('Northern Mariana Islands');
  });

  it('labels stored codes and rejects anything else', () => {
    expect(scholarshipLocationLabel('NC')).toBe('North Carolina');
    expect(scholarshipLocationLabel(OUTSIDE_US)).toBe('Outside the United States');
    expect(scholarshipLocationLabel(null)).toBeNull();
    expect(scholarshipLocationLabel('ZZ')).toBeNull();
    expect(isScholarshipLocation('NC')).toBe(true);
    expect(isScholarshipLocation('nc')).toBe(false);
    expect(isScholarshipLocation('ALL')).toBe(false);
    expect(isScholarshipLocation(undefined)).toBe(false);
  });
});
