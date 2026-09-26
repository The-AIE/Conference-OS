/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  normalizeAnalyticsId,
  safeGaMeasurementId,
  safeLinkedinPartnerId,
  safeMetaPixelId,
} from '@/lib/analytics-ids';

describe('analytics id validation', () => {
  it('accepts vendor-shaped ids', () => {
    expect(safeGaMeasurementId(' G-ABC1234567 ')).toBe('G-ABC1234567');
    expect(safeGaMeasurementId('g-abc1234567')).toBe('G-ABC1234567');
    expect(safeMetaPixelId('123456789012345')).toBe('123456789012345');
    expect(safeLinkedinPartnerId('1234567')).toBe('1234567');
  });

  it('returns null for absent values', () => {
    expect(safeGaMeasurementId(null)).toBeNull();
    expect(safeMetaPixelId('')).toBeNull();
    expect(safeLinkedinPartnerId('   ')).toBeNull();
  });

  it('rejects script-breaking payloads', () => {
    // A trailing backslash escapes the closing quote of the inline JS string.
    expect(safeGaMeasurementId('G-ABC1234\\')).toBeNull();
    expect(safeGaMeasurementId("G-1');alert(1);//")).toBeNull();
    expect(safeMetaPixelId('123\\')).toBeNull();
    expect(safeMetaPixelId('123</script><script>alert(1)</script>')).toBeNull();
    expect(safeLinkedinPartnerId('1\\')).toBeNull();
    expect(safeLinkedinPartnerId('1;alert(1)')).toBeNull();
  });

  it('normalizeAnalyticsId clears empties and throws on malformed input', () => {
    expect(normalizeAnalyticsId('gaMeasurementId', '  ')).toBeNull();
    expect(normalizeAnalyticsId('gaMeasurementId', 'g-abc1234567')).toBe('G-ABC1234567');
    expect(normalizeAnalyticsId('metaPixelId', '123456')).toBe('123456');
    expect(() => normalizeAnalyticsId('gaMeasurementId', 'G-1\\')).toThrow(
      /Invalid gaMeasurementId/
    );
  });
});
