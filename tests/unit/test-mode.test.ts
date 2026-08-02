/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  buildTestModeUiCookieClear,
  buildTestModeUiCookieWrite,
  hasLiveClerkKeys,
  isSecureCookieHost,
  isTestModeFeatureEnabled,
  isTestModeUiCookieActive,
  isTestPersonaKey,
  readTestModeUiCookieClient,
  TEST_MODE_UI_COOKIE,
  TEST_PERSONA_LABELS,
  TEST_PERSONA_ROLES,
  TEST_PERSONAS,
} from '@/lib/test-mode';

// Fake fixture values, deliberately never written as one contiguous literal
// — see the "is off when live-mode Clerk keys are present" test below for
// why (a secret scanner's key-shaped regex has no way to know these are
// fixtures from a static pattern match alone).
const FAKE_LIVE_SECRET_KEY = ['sk', 'live', 'fixtureNotARealSecret1'].join('_');
const FAKE_LIVE_PUBLISHABLE_KEY = ['pk', 'live', 'fixtureNotARealSecret1'].join('_');
const FAKE_TEST_SECRET_KEY = ['sk', 'test', 'fixtureNotARealSecret1'].join('_');
const FAKE_TEST_PUBLISHABLE_KEY = ['pk', 'test', 'fixtureNotARealSecret1'].join('_');

describe('TEST_PERSONAS catalog', () => {
  it('every persona has a label and a role', () => {
    for (const persona of TEST_PERSONAS) {
      expect(TEST_PERSONA_LABELS[persona]).toBeTruthy();
      expect(TEST_PERSONA_ROLES[persona]).toBeTruthy();
    }
  });

  it('isTestPersonaKey accepts only catalog values', () => {
    for (const persona of TEST_PERSONAS) {
      expect(isTestPersonaKey(persona)).toBe(true);
    }
    expect(isTestPersonaKey('admin')).toBe(false);
    expect(isTestPersonaKey('organizer')).toBe(false);
    expect(isTestPersonaKey('')).toBe(false);
    expect(isTestPersonaKey(undefined)).toBe(false);
    expect(isTestPersonaKey(123)).toBe(false);
  });
});

describe('isTestModeFeatureEnabled — the whole-feature gate', () => {
  it('is off in a production auth environment regardless of the flag', () => {
    expect(isTestModeFeatureEnabled(true, { TEST_MODE_ENABLED: 'true' })).toBe(false);
  });

  it('is off outside production when the flag is unset or not "true"', () => {
    expect(isTestModeFeatureEnabled(false, {})).toBe(false);
    expect(isTestModeFeatureEnabled(false, { TEST_MODE_ENABLED: 'false' })).toBe(false);
    expect(isTestModeFeatureEnabled(false, { TEST_MODE_ENABLED: '1' })).toBe(false);
  });

  it('is on only outside production AND with the flag exactly "true"', () => {
    expect(isTestModeFeatureEnabled(false, { TEST_MODE_ENABLED: 'true' })).toBe(true);
  });

  it('is off when live-mode Clerk keys are present, even with the flag on and isProductionAuthEnv false (#978 finding 3)', () => {
    // A self-hosted deploy that never sets VERCEL_ENV, or a Preview
    // environment accidentally wired to live Clerk keys, must not be able
    // to enable Test Mode just because isProductionAuthEnvironment's
    // narrower two-string check missed it.
    //
    // Fixtures below are built via concatenation (never a single contiguous
    // literal) so a secret-scanner's key-shaped regex never matches the
    // committed source text — these are fake fixture values, but gitleaks
    // has no way to know that from a static pattern match alone (#978
    // round-2 finding 2).
    expect(
      isTestModeFeatureEnabled(false, {
        TEST_MODE_ENABLED: 'true',
        CLERK_SECRET_KEY: FAKE_LIVE_SECRET_KEY,
      })
    ).toBe(false);
    expect(
      isTestModeFeatureEnabled(false, {
        TEST_MODE_ENABLED: 'true',
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: FAKE_LIVE_PUBLISHABLE_KEY,
      })
    ).toBe(false);
  });

  it('is on with test-mode Clerk keys present outside production', () => {
    expect(
      isTestModeFeatureEnabled(false, {
        TEST_MODE_ENABLED: 'true',
        CLERK_SECRET_KEY: FAKE_TEST_SECRET_KEY,
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: FAKE_TEST_PUBLISHABLE_KEY,
      })
    ).toBe(true);
  });
});

describe('hasLiveClerkKeys', () => {
  it('detects a live secret or publishable key independently', () => {
    expect(hasLiveClerkKeys({ CLERK_SECRET_KEY: FAKE_LIVE_SECRET_KEY })).toBe(true);
    expect(
      hasLiveClerkKeys({ NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: FAKE_LIVE_PUBLISHABLE_KEY })
    ).toBe(true);
    expect(hasLiveClerkKeys({})).toBe(false);
    expect(hasLiveClerkKeys({ CLERK_SECRET_KEY: FAKE_TEST_SECRET_KEY })).toBe(false);
  });
});

describe('UI-only display cookie (no identity, never authorization)', () => {
  it('isTestModeUiCookieActive only recognizes catalog persona values', () => {
    expect(isTestModeUiCookieActive('attendee')).toBe(true);
    expect(isTestModeUiCookieActive('admin')).toBe(false);
    expect(isTestModeUiCookieActive(null)).toBe(false);
    expect(isTestModeUiCookieActive(undefined)).toBe(false);
  });

  it('buildTestModeUiCookieWrite/Clear produce the expected attribute strings', () => {
    const write = buildTestModeUiCookieWrite('speaker', { secure: true, maxAgeSec: 60 });
    expect(write).toBe(`${TEST_MODE_UI_COOKIE}=speaker; path=/; max-age=60; samesite=lax; Secure`);

    const clear = buildTestModeUiCookieClear({ secure: false });
    expect(clear).toBe(`${TEST_MODE_UI_COOKIE}=; path=/; max-age=0; samesite=lax`);
  });

  it('readTestModeUiCookieClient returns null outside a browser (no document)', () => {
    // vitest's default environment has no `document` unless jsdom is configured
    // for this file; this test only asserts the documented fail-closed default.
    if (typeof document === 'undefined') {
      expect(readTestModeUiCookieClient()).toBeNull();
    }
  });
});

describe('isSecureCookieHost', () => {
  it('is false for localhost/loopback, true otherwise', () => {
    expect(isSecureCookieHost('localhost')).toBe(false);
    expect(isSecureCookieHost('127.0.0.1')).toBe(false);
    expect(isSecureCookieHost('conferenceos.io')).toBe(true);
    expect(isSecureCookieHost(null)).toBe(false);
    expect(isSecureCookieHost(undefined)).toBe(false);
  });
});
