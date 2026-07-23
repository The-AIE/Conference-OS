/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Stripe test-mode detection for beta checkout (issue #309).
 *
 * Test mode is derived solely from the publishable key prefix (`pk_test_`).
 * There is no separate fake-payment path and no DB flag — once
 * `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` / `STRIPE_SECRET_KEY` are set to
 * Stripe test keys, Checkout runs in test mode automatically.
 */

/** Stripe's public testing docs (canonical test cards + behaviours). */
export const STRIPE_TESTING_DOCS_URL = 'https://docs.stripe.com/testing';

/**
 * Canonical Stripe test-card display strings only.
 * These are public Stripe documentation values — never store real PANs.
 * Any future expiry, any 3-digit CVC, any ZIP works with these numbers.
 */
export const STRIPE_TEST_CARDS = [
  {
    number: '4242 4242 4242 4242',
    label: 'Success',
    description: 'Visa — payment succeeds',
  },
  {
    number: '4000 0000 0000 0002',
    label: 'Decline',
    description: 'Generic decline',
  },
  {
    number: '4000 0025 0000 3155',
    label: '3DS',
    description: 'Requires 3D Secure authentication',
  },
] as const;

/**
 * True when the configured publishable key is a Stripe test key.
 * Safe to call from server or client (reads `NEXT_PUBLIC_*` only).
 */
export function isTestMode(
  publishableKey: string | undefined = process.env
    .NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
): boolean {
  return (
    typeof publishableKey === 'string' && publishableKey.startsWith('pk_test_')
  );
}
