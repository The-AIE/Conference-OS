/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  EMAIL_VERIFY_LIFETIME_MS,
  PHONE_VERIFY_LIFETIME_MS,
  buildEmailVerifyUrl,
  canAccessRegistrationAsOwner,
  evaluateEmailVerification,
  evaluatePhoneVerification,
  hashVerifySecret,
  isEmailVerifyTokenShape,
  isPhoneVerifyCodeShape,
  issueEmailVerifyToken,
  issuePhoneVerifyCode,
} from '@/lib/registration-verify';

describe('registration contact verification (#290)', () => {
  const now = new Date('2026-07-22T12:00:00.000Z');

  describe('(a) token/code hash + expiry + single-use semantics', () => {
    it('issues opaque email tokens, stores only sha256 hashes, and sets expiry', () => {
      const issued = issueEmailVerifyToken(now);

      expect(isEmailVerifyTokenShape(issued.token)).toBe(true);
      expect(issued.tokenHash).toBe(hashVerifySecret(issued.token));
      expect(issued.tokenHash).not.toContain(issued.token.slice(0, 8));
      expect(issued.tokenHash).toMatch(/^[a-f0-9]{64}$/);
      expect(issued.expiresAt.getTime()).toBe(
        now.getTime() + EMAIL_VERIFY_LIFETIME_MS
      );
    });

    it('issues 6-digit phone codes with sha256 hashes and short expiry', () => {
      const issued = issuePhoneVerifyCode(now);

      expect(isPhoneVerifyCodeShape(issued.code)).toBe(true);
      expect(issued.code).toMatch(/^\d{6}$/);
      expect(issued.codeHash).toBe(hashVerifySecret(issued.code));
      expect(issued.codeHash).not.toContain(issued.code);
      expect(issued.expiresAt.getTime()).toBe(
        now.getTime() + PHONE_VERIFY_LIFETIME_MS
      );
    });

    it('treats a cleared hash after verify as reused (single-use)', () => {
      const issued = issueEmailVerifyToken(now);
      // Successful verify clears the stored hash
      expect(
        evaluateEmailVerification({
          storedHash: null,
          expiresAt: null,
          verifiedAt: null,
          providedToken: issued.token,
          now,
        })
      ).toBe('reused');

      const phone = issuePhoneVerifyCode(now);
      expect(
        evaluatePhoneVerification({
          storedHash: null,
          expiresAt: null,
          verifiedAt: null,
          providedCode: phone.code,
          now,
        })
      ).toBe('reused');
    });
  });

  describe('(b) correct token/code marks verified path; wrong/expired rejected', () => {
    it('accepts a valid unexpired email token', () => {
      const issued = issueEmailVerifyToken(now);
      expect(
        evaluateEmailVerification({
          storedHash: issued.tokenHash,
          expiresAt: issued.expiresAt,
          verifiedAt: null,
          providedToken: issued.token,
          now,
        })
      ).toBe('ok');
    });

    it('rejects wrong, expired, and already-verified email tokens', () => {
      const issued = issueEmailVerifyToken(now);
      expect(
        evaluateEmailVerification({
          storedHash: issued.tokenHash,
          expiresAt: issued.expiresAt,
          verifiedAt: null,
          providedToken: 'x'.repeat(43).replace(/x/g, 'A'),
          now,
        })
      ).toBe('invalid');

      expect(
        evaluateEmailVerification({
          storedHash: issued.tokenHash,
          expiresAt: new Date(now.getTime() - 1),
          verifiedAt: null,
          providedToken: issued.token,
          now,
        })
      ).toBe('expired');

      expect(
        evaluateEmailVerification({
          storedHash: issued.tokenHash,
          expiresAt: issued.expiresAt,
          verifiedAt: now,
          providedToken: issued.token,
          now,
        })
      ).toBe('already_verified');

      expect(
        evaluateEmailVerification({
          storedHash: issued.tokenHash,
          expiresAt: issued.expiresAt,
          verifiedAt: null,
          providedToken: 'not-a-token',
          now,
        })
      ).toBe('invalid');
    });

    it('accepts a valid phone code and rejects wrong/expired codes', () => {
      const issued = issuePhoneVerifyCode(now);
      expect(
        evaluatePhoneVerification({
          storedHash: issued.codeHash,
          expiresAt: issued.expiresAt,
          verifiedAt: null,
          providedCode: issued.code,
          now,
        })
      ).toBe('ok');

      expect(
        evaluatePhoneVerification({
          storedHash: issued.codeHash,
          expiresAt: issued.expiresAt,
          verifiedAt: null,
          providedCode: '000000' === issued.code ? '000001' : '000000',
          now,
        })
      ).toBe('invalid');

      expect(
        evaluatePhoneVerification({
          storedHash: issued.codeHash,
          expiresAt: new Date(now.getTime() - 1),
          verifiedAt: null,
          providedCode: issued.code,
          now,
        })
      ).toBe('expired');

      expect(
        evaluatePhoneVerification({
          storedHash: issued.codeHash,
          expiresAt: issued.expiresAt,
          verifiedAt: now,
          providedCode: issued.code,
          now,
        })
      ).toBe('already_verified');
    });
  });

  describe('(c) verification is scoped to the owning registration', () => {
    it('allows a signed-in owner and rejects another signed-in attendee', () => {
      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'user_alice',
          actorClerkUserId: 'user_alice',
        })
      ).toBe(true);

      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'user_alice',
          actorClerkUserId: 'user_bob',
        })
      ).toBe(false);
    });

    it('blocks unauthenticated access to a real Clerk-owned registration', () => {
      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'user_alice',
          actorClerkUserId: null,
        })
      ).toBe(false);
    });

    it('allows unauthenticated access only for anonymous-created registrations', () => {
      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'anon_abc123',
          actorClerkUserId: null,
          hasAnonymousOwnerProof: true,
        })
      ).toBe(true);

      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'anon_abc123',
          actorClerkUserId: 'user_alice',
        })
      ).toBe(false);
    });

    it('allows a signed-in actor only with HMAC-proven matching anon owner id', () => {
      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'anon_abc123',
          actorClerkUserId: 'user_alice',
          provenAnonymousOwnerId: 'anon_abc123',
        })
      ).toBe(true);

      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'anon_abc123',
          actorClerkUserId: 'user_alice',
          provenAnonymousOwnerId: 'anon_other',
        })
      ).toBe(false);

      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: 'user_alice',
          actorClerkUserId: 'user_bob',
          provenAnonymousOwnerId: 'anon_abc123',
        })
      ).toBe(false);
    });

    it('allows unauthenticated access for null-owner imports (EventBrite #1142)', () => {
      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: null,
          actorClerkUserId: null,
          hasAnonymousOwnerProof: true,
        })
      ).toBe(true);

      // Signed-in actor is not the owner of a null-clerk registration.
      expect(
        canAccessRegistrationAsOwner({
          registrationClerkUserId: null,
          actorClerkUserId: 'user_alice',
        })
      ).toBe(false);
    });

    it('builds email verify URLs scoped to the event slug and raw token', () => {
      const issued = issueEmailVerifyToken(now);
      const url = buildEmailVerifyUrl(
        'https://app.example.com',
        'example-conf',
        issued.token
      );
      expect(url).toBe(
        `https://app.example.com/events/example-conf/verify/email?token=${encodeURIComponent(issued.token)}`
      );
      // Raw token is in the link; hash is never exposed
      expect(url).not.toContain(issued.tokenHash);
    });
  });
});
