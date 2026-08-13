/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { dollarsToCents, centsToDollars, formatCentsUsd } from '../../src/lib/ticket-price';

describe('ticket price cents/dollars conversion (#289)', () => {
  it('converts dollars to integer cents (round-trip through the ticket model)', () => {
    expect(dollarsToCents(50)).toBe(5000);
    expect(dollarsToCents(49.99)).toBe(4999);
    expect(dollarsToCents(0)).toBe(0);
    expect(dollarsToCents(1234.5)).toBe(123450);
  });

  it('is NaN- and negative-safe (empty input must not corrupt the price)', () => {
    expect(dollarsToCents(NaN)).toBe(0);
    expect(dollarsToCents(-5)).toBe(0);
  });

  it('converts cents back to dollars', () => {
    expect(centsToDollars(5000)).toBe(50);
    expect(centsToDollars(4999)).toBe(49.99);
    expect(centsToDollars(0)).toBe(0);
  });

  it('formats cents as a USD string (no 100x display bug)', () => {
    expect(formatCentsUsd(5000)).toBe('$50.00');
    expect(formatCentsUsd(4999)).toBe('$49.99');
    expect(formatCentsUsd(0)).toBe('$0.00');
    expect(formatCentsUsd(100_000)).toBe('$1000.00');
  });

  it('a $50 ticket persists as 5000 cents and displays as $50.00', () => {
    const cents = dollarsToCents(50);
    expect(cents).toBe(5000);
    expect(formatCentsUsd(cents)).toBe('$50.00');
  });
});
