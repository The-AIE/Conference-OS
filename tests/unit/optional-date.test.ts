/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  normalizeOptionalDate,
  toDateInputValue,
} from '../../src/lib/optional-date';

describe('normalizeOptionalDate (#301)', () => {
  it('returns null for null, undefined, and empty string', () => {
    expect(normalizeOptionalDate(null)).toBeNull();
    expect(normalizeOptionalDate(undefined)).toBeNull();
    expect(normalizeOptionalDate('')).toBeNull();
  });

  it('passes through a valid Date instance', () => {
    const d = new Date('2026-06-15T12:00:00.000Z');
    const result = normalizeOptionalDate(d);
    expect(result).toBe(d);
    expect(result?.getTime()).toBe(d.getTime());
  });

  it('parses ISO strings into Date instances', () => {
    const result = normalizeOptionalDate('2026-06-15T00:00:00.000Z');
    expect(result).toBeInstanceOf(Date);
    expect(result?.toISOString()).toBe('2026-06-15T00:00:00.000Z');
  });

  it('returns null for invalid Date instances and unparseable strings', () => {
    expect(normalizeOptionalDate(new Date('not-a-date'))).toBeNull();
    expect(normalizeOptionalDate('not-a-date')).toBeNull();
  });
});

describe('toDateInputValue (#301)', () => {
  it('formats Date and string values as YYYY-MM-DD for date inputs', () => {
    expect(toDateInputValue(new Date('2026-06-15T12:00:00.000Z'))).toBe(
      '2026-06-15'
    );
    expect(toDateInputValue('2026-06-15T00:00:00.000Z')).toBe('2026-06-15');
  });

  it('returns empty string when there is no valid date (RSC-safe)', () => {
    expect(toDateInputValue(null)).toBe('');
    expect(toDateInputValue(undefined)).toBe('');
    expect(toDateInputValue('')).toBe('');
    expect(toDateInputValue('garbage')).toBe('');
  });

  it('does not throw when calling toISOString on a string-serialized RSC date', () => {
    // Regression: ticket.saleStartsAt?.toISOString() crashes when the prop
    // is a string after Server → Client serialization.
    const rscSerialized: string = '2026-09-01T00:00:00.000Z';
    expect(() => toDateInputValue(rscSerialized)).not.toThrow();
    expect(toDateInputValue(rscSerialized)).toBe('2026-09-01');
  });
});
