/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  centsToInput,
  dollarsToCents,
  parseVendorInput,
  resolveExpenseVendorName,
} from '../../src/lib/vendors-core';

describe('dollarsToCents / centsToInput (quoteAmountCents)', () => {
  it('converts plain dollars to cents', () => {
    expect(dollarsToCents('12.50')).toBe(1250);
    expect(dollarsToCents('100')).toBe(10000);
    expect(dollarsToCents('0')).toBe(0);
    expect(dollarsToCents('0.01')).toBe(1);
  });

  it('strips currency symbols and commas', () => {
    expect(dollarsToCents('$1,234.56')).toBe(123456);
    expect(dollarsToCents('  9,999  ')).toBe(999900);
  });

  it('returns null for empty or invalid input', () => {
    expect(dollarsToCents('')).toBeNull();
    expect(dollarsToCents('   ')).toBeNull();
    expect(dollarsToCents('abc')).toBeNull();
    expect(dollarsToCents('-5')).toBeNull();
  });

  it('formats cents back for money inputs', () => {
    expect(centsToInput(1250)).toBe('12.50');
    expect(centsToInput(10000)).toBe('100');
    expect(centsToInput(null)).toBe('');
    expect(centsToInput(undefined)).toBe('');
    expect(centsToInput(1)).toBe('0.01');
  });

  it('round-trips quote amounts used by the vendor form', () => {
    const samples = ['50', '12.50', '1,000', '$2,500.00'];
    for (const sample of samples) {
      const cents = dollarsToCents(sample);
      expect(cents).not.toBeNull();
      const back = dollarsToCents(centsToInput(cents));
      expect(back).toBe(cents);
    }
  });
});

describe('resolveExpenseVendorName (display fallback)', () => {
  it('prefers vendorRecord.name when vendorId is linked', () => {
    expect(
      resolveExpenseVendorName({
        vendorId: 'v1',
        vendor: 'Legacy Free Text',
        vendorRecord: { name: 'Structured Co' },
      })
    ).toBe('Structured Co');
  });

  it('falls back to legacy free-text when not linked', () => {
    expect(
      resolveExpenseVendorName({
        vendorId: null,
        vendor: 'Legacy Free Text',
        vendorRecord: null,
      })
    ).toBe('Legacy Free Text');
  });

  it('falls back to legacy string when linked but record missing', () => {
    expect(
      resolveExpenseVendorName({
        vendorId: 'v1',
        vendor: 'Legacy Free Text',
        vendorRecord: null,
      })
    ).toBe('Legacy Free Text');
  });

  it('returns null when neither linked name nor legacy string is present', () => {
    expect(
      resolveExpenseVendorName({
        vendorId: null,
        vendor: null,
        vendorRecord: null,
      })
    ).toBeNull();
    expect(
      resolveExpenseVendorName({
        vendorId: null,
        vendor: '   ',
        vendorRecord: null,
      })
    ).toBeNull();
  });
});

describe('parseVendorInput', () => {
  it('accepts quoteAmountCents as integer cents', () => {
    const result = parseVendorInput({
      name: 'AV Rentals',
      quoteAmountCents: 250000,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.quoteAmountCents).toBe(250000);
      expect(result.value.name).toBe('AV Rentals');
    }
  });

  it('rejects negative quoteAmountCents', () => {
    const result = parseVendorInput({
      name: 'AV Rentals',
      quoteAmountCents: -1,
    });
    expect(result.ok).toBe(false);
  });
});
