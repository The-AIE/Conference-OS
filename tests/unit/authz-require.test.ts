/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, test } from 'vitest';
import {
  AUTHZ_REQUIRE_REAL_CLERK_ENV,
  assertAuthzClerkReadyOrThrow,
  clerkAuthzMissingReason,
  clerkAuthzRequireFailureMessage,
  evaluateAuthzClerkGate,
  isAuthzRequireRealClerk,
  isClerkConfiguredFromEnv,
} from '../e2e/helpers/authz-require';

// Fixture only needs to be non-empty and free of the literal substring
// "placeholder" — it does not need to look like a real Clerk/Stripe key.
// A Stripe-token-shaped string here previously false-positived the
// gitleaks secrets scan.
const realKeys = {
  CLERK_SECRET_KEY: 'test-fixture-clerk-secret',
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'test-fixture-clerk-publishable',
};

// No sk_test_/pk_test_ prefix: only the literal "placeholder" substring
// matters to isClerkConfiguredFromEnv, and that shape previously
// false-positived the gitleaks secrets scan.
const placeholderKeys = {
  CLERK_SECRET_KEY: 'placeholder-value',
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'placeholder-value',
};

describe('authz require-mode gate (#690)', () => {
  test('isAuthzRequireRealClerk is true only for exact "1"', () => {
    expect(isAuthzRequireRealClerk({})).toBe(false);
    expect(isAuthzRequireRealClerk({ [AUTHZ_REQUIRE_REAL_CLERK_ENV]: '0' })).toBe(
      false
    );
    expect(isAuthzRequireRealClerk({ [AUTHZ_REQUIRE_REAL_CLERK_ENV]: 'true' })).toBe(
      false
    );
    expect(isAuthzRequireRealClerk({ [AUTHZ_REQUIRE_REAL_CLERK_ENV]: '1' })).toBe(
      true
    );
  });

  test('isClerkConfiguredFromEnv rejects missing and placeholder keys', () => {
    expect(isClerkConfiguredFromEnv({})).toBe(false);
    expect(isClerkConfiguredFromEnv({ CLERK_SECRET_KEY: 'sk_test_x' })).toBe(
      false
    );
    expect(isClerkConfiguredFromEnv(placeholderKeys)).toBe(false);
    expect(isClerkConfiguredFromEnv(realKeys)).toBe(true);
  });

  test('secret-free lane skips when keys missing', () => {
    const gate = evaluateAuthzClerkGate({});
    expect(gate).toEqual({
      ok: false,
      configured: false,
      mode: 'skip',
      reason: clerkAuthzMissingReason(),
    });
  });

  test('require lane fails (not skips) when keys missing', () => {
    const gate = evaluateAuthzClerkGate({
      [AUTHZ_REQUIRE_REAL_CLERK_ENV]: '1',
    });
    expect(gate).toEqual({
      ok: false,
      configured: false,
      mode: 'fail',
      reason: clerkAuthzMissingReason(),
    });
  });

  test('require lane fails on placeholder keys', () => {
    const gate = evaluateAuthzClerkGate({
      ...placeholderKeys,
      [AUTHZ_REQUIRE_REAL_CLERK_ENV]: '1',
    });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.mode).toBe('fail');
  });

  test('configured keys always ok regardless of require flag', () => {
    expect(evaluateAuthzClerkGate(realKeys)).toEqual({
      ok: true,
      configured: true,
    });
    expect(
      evaluateAuthzClerkGate({
        ...realKeys,
        [AUTHZ_REQUIRE_REAL_CLERK_ENV]: '1',
      })
    ).toEqual({ ok: true, configured: true });
  });

  test('assertAuthzClerkReadyOrThrow is silent when configured', () => {
    expect(() => assertAuthzClerkReadyOrThrow(realKeys)).not.toThrow();
  });

  test('assertAuthzClerkReadyOrThrow is silent on skip-mode missing keys', () => {
    expect(() => assertAuthzClerkReadyOrThrow({})).not.toThrow();
  });

  test('assertAuthzClerkReadyOrThrow fails closed in require mode without secrets', () => {
    expect(() =>
      assertAuthzClerkReadyOrThrow({ [AUTHZ_REQUIRE_REAL_CLERK_ENV]: '1' })
    ).toThrow(/AUTHZ_REQUIRE_REAL_CLERK=1/);
  });

  test('failure message names secret keys and environment, never values', () => {
    const msg = clerkAuthzRequireFailureMessage();
    expect(msg).toContain('CLERK_SECRET_KEY');
    expect(msg).toContain('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY');
    expect(msg).toContain('clerk-authz-ci');
    expect(msg).toContain('docs/runbooks/clerk-authz-ci.md');
    // Must not embed any sample secret material.
    expect(msg).not.toMatch(/sk_live_|pk_live_|sk_test_[A-Za-z0-9]{8,}/);
  });
});
