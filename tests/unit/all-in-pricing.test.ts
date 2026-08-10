/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  checkAllInPricingInvariant,
  disclosedTaxCentsFromSession,
} from '@/lib/all-in-pricing';

/**
 * #20 FTC all-in pricing invariant.
 * Once Stripe Tax is enabled, the charged session total may exceed the
 * ticket price shown pre-checkout only by the tax amount Stripe discloses
 * on the session itself — not by silent platform fees or other add-ons.
 */
describe('all-in pricing invariant (#20)', () => {
  it('passes when amount_total equals the displayed ticket price and tax is zero', () => {
    const result = checkAllInPricingInvariant({
      displayedPriceCents: 29900,
      session: {
        amount_total: 29900,
        total_details: { amount_tax: 0 },
      },
    });
    expect(result.ok).toBe(true);
    expect(result.disclosedTaxCents).toBe(0);
    expect(result.excessCents).toBe(0);
  });

  it('passes when amount_total = displayed + disclosed tax from total_details', () => {
    const result = checkAllInPricingInvariant({
      displayedPriceCents: 29900,
      session: {
        amount_total: 32167,
        total_details: { amount_tax: 2267 },
      },
    });
    expect(result.ok).toBe(true);
    expect(result.disclosedTaxCents).toBe(2267);
    expect(result.excessCents).toBe(0);
  });

  it('passes when tax is disclosed only via total_tax_amounts lines', () => {
    expect(
      disclosedTaxCentsFromSession({
        total_tax_amounts: [{ amount: 1000 }, { amount: 250 }],
      })
    ).toBe(1250);

    const result = checkAllInPricingInvariant({
      displayedPriceCents: 10000,
      session: {
        amount_total: 11250,
        total_tax_amounts: [{ amount: 1000 }, { amount: 250 }],
      },
    });
    expect(result.ok).toBe(true);
  });

  it('fails when automatic_tax (or any silent charge) inflates total without disclosed tax', () => {
    // Buyer saw $299.00; Stripe charges $321.67 with no tax lines — silent inflation.
    const result = checkAllInPricingInvariant({
      displayedPriceCents: 29900,
      session: {
        amount_total: 32167,
        total_details: { amount_tax: 0 },
        total_tax_amounts: [],
      },
    });
    expect(result.ok).toBe(false);
    expect(result.excessCents).toBe(2267);
    expect(result.disclosedTaxCents).toBe(0);
  });

  it('fails when charged total exceeds displayed price by more than disclosed tax', () => {
    // Disclosed tax $10; charged $20 more than ticket — $10 unexplained.
    const result = checkAllInPricingInvariant({
      displayedPriceCents: 10000,
      session: {
        amount_total: 12000,
        total_details: { amount_tax: 1000 },
      },
    });
    expect(result.ok).toBe(false);
    expect(result.excessCents).toBe(1000);
  });

  it('treats a missing amount_total as zero (no silent charge allowed above display)', () => {
    const result = checkAllInPricingInvariant({
      displayedPriceCents: 5000,
      session: {},
    });
    expect(result.ok).toBe(true);
    expect(result.amountTotalCents).toBe(0);
  });
});
