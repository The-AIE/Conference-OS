/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  type EventAccessCookieEnv,
  EVENT_ACCESS_COOKIE_TTL_MS,
  EVENT_ACCESS_RATE_LIMIT_MAX,
  _resetEventAccessRateLimitForTests,
  checkEventAccessRateLimit,
  evaluateEventAccessGate,
  eventAccessCookieName,
  eventNeedsPasswordGate,
  hashEventAccessPassword,
  hasValidEventAccessCookie as hasValidEventAccessCookieWithHash,
  isPrivateVisibility,
  isPubliclyListedVisibility,
  issueEventAccessToken as issueEventAccessTokenWithHash,
  verifyEventAccessPassword,
  verifyEventAccessToken as verifyEventAccessTokenWithHash,
} from '@/lib/event-access';

import { _resetRateLimitForTests, _setRateLimitBackendForTests, _setRateLimitStoreForTests } from '@/lib/rate-limit';

const ENV = { EVENT_ACCESS_SECRET: 'test-event-access-secret-116' };
const OTHER_ENV = { EVENT_ACCESS_SECRET: 'different-secret' };
const HASH = '$2a$10$placeholder';
// Keep the cookie fixture's password binding in one place.
const issueEventAccessToken = (slug: string, now: number, env: EventAccessCookieEnv) => issueEventAccessTokenWithHash(slug, HASH, now, env);
const verifyEventAccessToken = (token: string, slug: string, now: number, env: EventAccessCookieEnv) => verifyEventAccessTokenWithHash(token, slug, HASH, now, env);
const hasValidEventAccessCookie = (token: string, slug: string, now: number, env: EventAccessCookieEnv) => hasValidEventAccessCookieWithHash(token, slug, HASH, now, env);
const NOW = Date.parse('2026-07-23T12:00:00.000Z');

describe('event access (#116)', () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    _resetEventAccessRateLimitForTests();
  });

  describe('visibility helpers', () => {
    it('treats null and PUBLIC as listed; PRIVATE as unlisted', () => {
      expect(isPubliclyListedVisibility(null)).toBe(true);
      expect(isPubliclyListedVisibility(undefined)).toBe(true);
      expect(isPubliclyListedVisibility('PUBLIC')).toBe(true);
      expect(isPubliclyListedVisibility('PRIVATE')).toBe(false);
      expect(isPrivateVisibility('PRIVATE')).toBe(true);
      expect(isPrivateVisibility('PUBLIC')).toBe(false);
    });

    it('needs password gate only for PRIVATE with a non-empty hash', () => {
      expect(eventNeedsPasswordGate('PUBLIC', 'hash')).toBe(false);
      expect(eventNeedsPasswordGate(null, 'hash')).toBe(false);
      expect(eventNeedsPasswordGate('PRIVATE', null)).toBe(false);
      expect(eventNeedsPasswordGate('PRIVATE', '')).toBe(false);
      expect(eventNeedsPasswordGate('PRIVATE', '$2a$10$abc')).toBe(true);
    });
  });

  describe('password hash + verify', () => {
    it('accepts the correct password and rejects the wrong one', async () => {
      const hash = await hashEventAccessPassword('correct-horse');
      expect(hash).not.toContain('correct-horse');
      expect(await verifyEventAccessPassword('correct-horse', hash)).toBe(true);
      expect(await verifyEventAccessPassword('wrong-password', hash)).toBe(false);
      expect(await verifyEventAccessPassword('', hash)).toBe(false);
      expect(await verifyEventAccessPassword('correct-horse', null)).toBe(false);
    });
  });

  describe('signed access cookie', () => {
    it('round-trips a token scoped to the event slug', () => {
      const token = issueEventAccessToken('private-dinner', NOW, ENV);
      const payload = verifyEventAccessToken(
        token,
        'private-dinner',
        NOW,
        ENV
      );
      expect(payload).toEqual({
        slug: 'private-dinner',
        iat: NOW,
        kind: 'event_access',
      });
      expect(hasValidEventAccessCookie(token, 'private-dinner', NOW, ENV)).toBe(
        true
      );
    });

    it('rejects a cookie for a different event slug', () => {
      const token = issueEventAccessToken('private-dinner', NOW, ENV);
      expect(
        verifyEventAccessToken(token, 'other-event', NOW, ENV)
      ).toBeNull();
      expect(
        hasValidEventAccessCookie(token, 'other-event', NOW, ENV)
      ).toBe(false);
    });

    it('throws in production auth env when no signing secrets are set (#852)', () => {
      expect(() =>
        issueEventAccessToken('private-dinner', NOW, {
          VERCEL_ENV: 'production',
        })
      ).toThrow(/EVENT_ACCESS_SECRET/);
      expect(() =>
        issueEventAccessToken('private-dinner', NOW, {
          NEXT_PUBLIC_APP_ENV: 'production',
        })
      ).toThrow(/EVENT_ACCESS_SECRET/);
      // Self-hosted NODE_ENV=production must also refuse the public fallback (#534).
      expect(() =>
        issueEventAccessToken('private-dinner', NOW, {
          NODE_ENV: 'production',
        })
      ).toThrow(/EVENT_ACCESS_SECRET/);
      expect(() => issueEventAccessToken('private-dinner', NOW, { NODE_ENV: 'development' })).not.toThrow();
    });

    it('rejects tampered, forged, wrong-secret, and expired tokens', () => {
      const token = issueEventAccessToken('private-dinner', NOW, ENV);
      const [body, sig] = token.split('.');
      const tamperedBody =
        body.slice(0, -1) + (body.endsWith('A') ? 'B' : 'A');
      expect(
        verifyEventAccessToken(`${tamperedBody}.${sig}`, 'private-dinner', NOW, ENV)
      ).toBeNull();
      expect(
        verifyEventAccessToken(`${body}.not-real`, 'private-dinner', NOW, ENV)
      ).toBeNull();
      expect(
        verifyEventAccessToken(token, 'private-dinner', NOW, OTHER_ENV)
      ).toBeNull();
      expect(
        verifyEventAccessToken(
          token,
          'private-dinner',
          NOW + EVENT_ACCESS_COOKIE_TTL_MS + 1,
          ENV
        )
      ).toBeNull();
    });

    it('uses a stable cookie name derived from the slug', () => {
      expect(eventAccessCookieName('my-event')).toBe('cos_evt_access_my-event');
    });
  });

  describe('evaluateEventAccessGate', () => {
    it('allows PUBLIC path untouched', () => {
      expect(
        evaluateEventAccessGate({
          visibility: 'PUBLIC',
          accessPasswordHash: null,
          cookieToken: null,
          eventSlug: 'open-conf',
        })
      ).toEqual({ allowed: true, reason: 'public' });
    });

    it('allows private without password (unlisted-but-linkable)', () => {
      expect(
        evaluateEventAccessGate({
          visibility: 'PRIVATE',
          accessPasswordHash: null,
          cookieToken: null,
          eventSlug: 'unlisted',
        })
      ).toEqual({ allowed: true, reason: 'unlisted_open' });
    });

    it('rejects private+password without cookie; allows with valid cookie', () => {
      const token = issueEventAccessToken('gated', NOW, ENV);
      expect(
        evaluateEventAccessGate({
          visibility: 'PRIVATE',
          accessPasswordHash: '$2a$10$placeholder',
          cookieToken: null,
          eventSlug: 'gated',
          now: NOW,
          env: ENV,
        })
      ).toEqual({ allowed: false, reason: 'needs_password' });

      expect(
        evaluateEventAccessGate({
          visibility: 'PRIVATE',
          accessPasswordHash: '$2a$10$placeholder',
          cookieToken: token,
          eventSlug: 'gated',
          now: NOW,
          env: ENV,
        })
      ).toEqual({ allowed: true, reason: 'cookie' });
    });

    it('allows the access path even without a cookie (no redirect loop)', () => {
      expect(
        evaluateEventAccessGate({
          visibility: 'PRIVATE',
          accessPasswordHash: '$2a$10$placeholder',
          cookieToken: null,
          eventSlug: 'gated',
          isAccessPath: true,
        })
      ).toEqual({ allowed: true, reason: 'access_path' });
    });
  });

  describe('rate limit', () => {
    it('blocks after too many attempts in the window', async () => {
      vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
      const key = 'evt-access:gated:1.2.3.4';
      for (let i = 0; i < EVENT_ACCESS_RATE_LIMIT_MAX; i++) {
        expect((await checkEventAccessRateLimit(key, NOW + i)).allowed).toBe(true);
      }
      expect((await checkEventAccessRateLimit(key, NOW + 100)).allowed).toBe(false);
    });
  });
});

afterEach(() => { _resetRateLimitForTests(); vi.unstubAllEnvs(); });
it('uses the shared store and fails closed on backend failure (#528)', async () => { vi.stubEnv('RATE_LIMIT_DISABLED', 'false'); _setRateLimitBackendForTests('db');
  _setRateLimitStoreForTests({ hit: async () => { throw new Error('unavailable'); } });
  expect((await checkEventAccessRateLimit('gated:192.0.2.1')).allowed).toBe(false);
});
it('counts the same event/address across callers while isolating other events (#528)', async () => { vi.stubEnv('RATE_LIMIT_DISABLED', 'false'); const hits = new Map<string, number>();
  _setRateLimitStoreForTests({ hit: async (key, windowMs, now) => {
    const count = (hits.get(key) ?? 0) + 1; hits.set(key, count); return { count, resetAt: now + windowMs }; } });
  for (let i = 0; i < 10; i++) expect((await checkEventAccessRateLimit('one:192.0.2.1')).allowed).toBe(true);
  expect((await checkEventAccessRateLimit('one:192.0.2.1')).allowed).toBe(false);
  expect((await checkEventAccessRateLimit('two:192.0.2.1')).allowed).toBe(true); expect(hits.size).toBe(2);
});
