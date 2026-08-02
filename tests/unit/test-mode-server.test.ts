/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  buildFabricatedIdentity,
  issueTestModeToken,
  resolveTestIdentityOverride,
  TEST_MODE_SESSION_TTL_MS,
  verifyTestModeToken,
  type RealAdminIdentity,
} from '@/lib/test-mode-server';

const ENV = { TEST_MODE_SECRET: 'test-mode-secret-p1' };
const OTHER_ENV = { TEST_MODE_SECRET: 'other-secret' };
const NON_PROD_ENV = { ...ENV, TEST_MODE_ENABLED: 'true' };
const NOW = Date.parse('2026-07-31T12:00:00.000Z');

const ADMIN: RealAdminIdentity = { userId: 'user_admin_1', isAdmin: true };
const OTHER_ADMIN: RealAdminIdentity = { userId: 'user_admin_2', isAdmin: true };
const NON_ADMIN: RealAdminIdentity = { userId: 'user_admin_1', isAdmin: false };

describe('issueTestModeToken / verifyTestModeToken (signed capability)', () => {
  it('round-trips a token bound to persona + activating admin', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, ENV);
    expect(token).toBeTruthy();
    const payload = verifyTestModeToken(token!, NOW, ENV);
    expect(payload).toEqual({
      kind: 'test-mode',
      persona: 'attendee',
      activatedByClerkUserId: ADMIN.userId,
      exp: NOW + TEST_MODE_SESSION_TTL_MS,
    });
  });

  it('rejects an unknown persona or empty activating user at mint time', () => {
    // @ts-expect-error deliberately invalid persona
    expect(issueTestModeToken('organizer', ADMIN.userId, NOW, undefined, ENV)).toBeNull();
    expect(issueTestModeToken('attendee', '', NOW, undefined, ENV)).toBeNull();
    expect(issueTestModeToken('attendee', '   ', NOW, undefined, ENV)).toBeNull();
  });

  it('rejects a token verified with the wrong secret (tamper-equivalent)', () => {
    const token = issueTestModeToken('speaker', ADMIN.userId, NOW, undefined, ENV)!;
    expect(verifyTestModeToken(token, NOW, OTHER_ENV)).toBeNull();
  });

  it('rejects a tampered body or signature', () => {
    const token = issueTestModeToken('sponsor', ADMIN.userId, NOW, undefined, ENV)!;
    const [body] = token.split('.');
    expect(verifyTestModeToken(`${body}.not-a-real-signature`, NOW, ENV)).toBeNull();

    const tamperedBody = Buffer.from(
      JSON.stringify({
        kind: 'test-mode',
        persona: 'admin', // escalated from the original 'sponsor'
        activatedByClerkUserId: ADMIN.userId,
        exp: NOW + TEST_MODE_SESSION_TTL_MS,
      }),
      'utf8'
    ).toString('base64url');
    const [, sig] = token.split('.');
    expect(verifyTestModeToken(`${tamperedBody}.${sig}`, NOW, ENV)).toBeNull();
  });

  it('rejects an expired token and a far-future issued token', () => {
    const token = issueTestModeToken('volunteer', ADMIN.userId, NOW, undefined, ENV)!;
    expect(verifyTestModeToken(token, NOW + TEST_MODE_SESSION_TTL_MS + 1, ENV)).toBeNull();

    const farFuture = issueTestModeToken(
      'volunteer',
      ADMIN.userId,
      NOW,
      TEST_MODE_SESSION_TTL_MS * 100,
      ENV
    )!;
    expect(verifyTestModeToken(farFuture, NOW, ENV)).toBeNull();
  });

  it('rejects malformed input', () => {
    expect(verifyTestModeToken(null, NOW, ENV)).toBeNull();
    expect(verifyTestModeToken('', NOW, ENV)).toBeNull();
    expect(verifyTestModeToken('one-part-only', NOW, ENV)).toBeNull();
    expect(verifyTestModeToken('a.b.c', NOW, ENV)).toBeNull();
  });
});

describe('resolveTestIdentityOverride — the actual security boundary', () => {
  it('applies when the feature is enabled, the cookie is valid, and the current session is the same admin', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
    expect(resolveTestIdentityOverride(token, ADMIN, NOW, NON_PROD_ENV)).toBe('attendee');
  });

  it('fails closed when the feature flag is unset (even with a perfectly valid cookie + admin)', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, ENV)!;
    expect(resolveTestIdentityOverride(token, ADMIN, NOW, ENV)).toBeNull();
  });

  it('fails closed in a production auth environment regardless of the flag', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
    const prodEnv = { ...NON_PROD_ENV, VERCEL_ENV: 'production' };
    expect(resolveTestIdentityOverride(token, ADMIN, NOW, prodEnv)).toBeNull();
  });

  it('fails closed when no cookie is present', () => {
    expect(resolveTestIdentityOverride(null, ADMIN, NOW, NON_PROD_ENV)).toBeNull();
    expect(resolveTestIdentityOverride(undefined, ADMIN, NOW, NON_PROD_ENV)).toBeNull();
  });

  it('fails closed when the current caller is not signed in at all', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
    expect(resolveTestIdentityOverride(token, null, NOW, NON_PROD_ENV)).toBeNull();
  });

  it('fails closed when the current caller is signed in but not an admin', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
    expect(resolveTestIdentityOverride(token, NON_ADMIN, NOW, NON_PROD_ENV)).toBeNull();
  });

  it('fails closed when a DIFFERENT admin is currently signed in than who activated it (rebinding guard)', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
    expect(resolveTestIdentityOverride(token, OTHER_ADMIN, NOW, NON_PROD_ENV)).toBeNull();
  });

  it('fails closed once the token has expired even for the correct admin', () => {
    const token = issueTestModeToken('attendee', ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
    expect(
      resolveTestIdentityOverride(token, ADMIN, NOW + TEST_MODE_SESSION_TTL_MS + 1, NON_PROD_ENV)
    ).toBeNull();
  });

  it('never returns anything but the exact catalog persona from the token', () => {
    for (const persona of ['attendee', 'speaker', 'sponsor', 'volunteer'] as const) {
      const token = issueTestModeToken(persona, ADMIN.userId, NOW, undefined, NON_PROD_ENV)!;
      expect(resolveTestIdentityOverride(token, ADMIN, NOW, NON_PROD_ENV)).toBe(persona);
    }
  });
});

describe('buildFabricatedIdentity', () => {
  it('never collides with a real Clerk id and uses a non-deliverable .invalid email', () => {
    for (const persona of ['attendee', 'speaker', 'sponsor', 'volunteer'] as const) {
      const identity = buildFabricatedIdentity(persona);
      expect(identity.id).toBe(`test-mode-${persona}`);
      expect(identity.email).toMatch(/@test-mode\.conferenceos\.invalid$/);
      expect(identity.id).not.toMatch(/^user_/); // never looks like a real Clerk id
    }
  });

  it('maps each persona to its documented effective role', () => {
    expect(buildFabricatedIdentity('attendee').role).toBe('attendee');
    expect(buildFabricatedIdentity('speaker').role).toBe('speaker');
    expect(buildFabricatedIdentity('sponsor').role).toBe('sponsor');
    // Volunteer signup has no dedicated role gate — lowest-privilege default.
    expect(buildFabricatedIdentity('volunteer').role).toBe('attendee');
  });
});
