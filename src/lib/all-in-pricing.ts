/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * FTC all-in pricing helpers for Stripe Tax (#20).
 *
 * ConferenceOS does not add platform/service fees on top of ticket price.
 * Once `automatic_tax: { enabled: true }` is live, Stripe Tax may add tax
 * above the amount shown before checkout. The first displayed price must not
 * be inflated by silent non-optional charges: any excess over the displayed
 * ticket total must be attributable to tax Stripe itself discloses on the
 * Checkout Session (`total_details.amount_tax` or `total_tax_amounts`).
 */

export type StripeSessionTaxShape = {
  /** Checkout Session `amount_total` (cents charged). */
  amount_total?: number | null;
  total_details?: {
    amount_tax?: number | null;
  } | null;
  total_tax_amounts?: Array<{ amount: number }> | null;
};

export type AllInPricingCheck = {
  ok: boolean;
  displayedPriceCents: number;
  amountTotalCents: number;
  disclosedTaxCents: number;
  /** Positive when amount_total exceeds displayed + disclosed tax. */
  excessCents: number;
};

/**
 * Sum tax Stripe discloses on a Checkout Session-like object.
 * Prefers `total_details.amount_tax`; falls back to summing `total_tax_amounts`.
 */
export function disclosedTaxCentsFromSession(
  session: StripeSessionTaxShape
): number {
  const fromDetails = session.total_details?.amount_tax;
  if (typeof fromDetails === 'number' && Number.isFinite(fromDetails)) {
    return Math.max(0, Math.trunc(fromDetails));
  }
  const lines = session.total_tax_amounts;
  if (!lines?.length) return 0;
  return lines.reduce((sum, line) => {
    const amount = typeof line.amount === 'number' ? line.amount : 0;
    return sum + Math.max(0, Math.trunc(amount));
  }, 0);
}

/**
 * Invariant: charged total ≤ displayed ticket price + tax Stripe discloses.
 * Fails if automatic_tax (or any other silent add-on) inflates the charge
 * without a matching disclosed tax amount on the session response.
 */
export function checkAllInPricingInvariant(input: {
  displayedPriceCents: number;
  session: StripeSessionTaxShape;
}): AllInPricingCheck {
  const displayedPriceCents = Math.max(
    0,
    Math.trunc(input.displayedPriceCents)
  );
  const amountTotalCents =
    typeof input.session.amount_total === 'number' &&
    Number.isFinite(input.session.amount_total)
      ? Math.max(0, Math.trunc(input.session.amount_total))
      : 0;
  const disclosedTaxCents = disclosedTaxCentsFromSession(input.session);
  const maxAllowed = displayedPriceCents + disclosedTaxCents;
  const excessCents = Math.max(0, amountTotalCents - maxAllowed);
  return {
    ok: excessCents === 0,
    displayedPriceCents,
    amountTotalCents,
    disclosedTaxCents,
    excessCents,
  };
}
