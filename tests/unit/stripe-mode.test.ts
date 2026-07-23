/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  isTestMode,
  STRIPE_TEST_CARDS,
  STRIPE_TESTING_DOCS_URL,
} from '@/lib/stripe-mode';

const originalPublishable = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

afterEach(() => {
  if (originalPublishable === undefined) {
    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  } else {
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = originalPublishable;
  }
});

describe('isTestMode', () => {
  it('returns true for pk_test_ publishable keys', () => {
    expect(isTestMode('pk_test_unit_value')).toBe(true);
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_from_env';
    expect(isTestMode()).toBe(true);
  });

  it('returns false for pk_live_ publishable keys', () => {
    expect(isTestMode('pk_live_unit_value')).toBe(false);
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_live_from_env';
    expect(isTestMode()).toBe(false);
  });

  it('returns false when the key is missing or not a test key', () => {
    expect(isTestMode(undefined)).toBe(false);
    expect(isTestMode('')).toBe(false);
    expect(isTestMode('pk_other')).toBe(false);
    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    expect(isTestMode()).toBe(false);
  });
});

describe('Stripe test-card catalog', () => {
  it('lists only the well-known Stripe documentation card strings', () => {
    expect(STRIPE_TEST_CARDS.map((c) => c.number)).toEqual([
      '4242 4242 4242 4242',
      '4000 0000 0000 0002',
      '4000 0025 0000 3155',
    ]);
    expect(STRIPE_TESTING_DOCS_URL).toBe('https://docs.stripe.com/testing');
  });
});
