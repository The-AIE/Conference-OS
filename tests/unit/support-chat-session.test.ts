/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  SUPPORT_CHAT_OWNERSHIP_COOKIE,
  SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS,
  SUPPORT_CHAT_OWNERSHIP_TTL_MS,
  bindSupportChatSession,
  clientOwnsSupportChatSession,
  signSupportChatOwnership,
  supportChatOwnershipCookieOptions,
  verifySupportChatOwnership,
} from '@/lib/support-chat-session';

const ENV = { SUPPORT_CHAT_SECRET: 'test-support-chat-secret-508' };
const OTHER_ENV = { SUPPORT_CHAT_SECRET: 'different-secret' };
const NOW = Date.parse('2026-07-23T12:00:00.000Z');

describe('support-chat session ownership (#508)', () => {
  describe('sign + verify', () => {
    it('round-trips a signed ownership token', () => {
      const token = signSupportChatOwnership(
        ['chat_alice', 'chat_bob'],
        NOW,
        ENV
      );
      const payload = verifySupportChatOwnership(token, NOW, ENV);
      expect(payload).toEqual({
        s: ['chat_alice', 'chat_bob'],
        iat: NOW,
      });
    });

    it('rejects a tampered payload with a valid-looking signature half', () => {
      const token = signSupportChatOwnership(['chat_alice'], NOW, ENV);
      const [body, sig] = token.split('.');
      // Flip a char in the body while keeping the original signature.
      const tamperedBody =
        body.slice(0, -1) + (body.endsWith('A') ? 'B' : 'A');
      expect(
        verifySupportChatOwnership(`${tamperedBody}.${sig}`, NOW, ENV)
      ).toBeNull();
    });

    it('rejects a forged signature for a known payload', () => {
      const token = signSupportChatOwnership(['chat_alice'], NOW, ENV);
      const [body] = token.split('.');
      expect(
        verifySupportChatOwnership(`${body}.not-a-real-signature`, NOW, ENV)
      ).toBeNull();
    });

    it('rejects tokens signed with a different secret', () => {
      const token = signSupportChatOwnership(['chat_alice'], NOW, ENV);
      expect(verifySupportChatOwnership(token, NOW, OTHER_ENV)).toBeNull();
    });

    it('rejects expired tokens past the ownership TTL', () => {
      const token = signSupportChatOwnership(['chat_alice'], NOW, ENV);
      const afterExpiry = NOW + SUPPORT_CHAT_OWNERSHIP_TTL_MS + 1;
      expect(verifySupportChatOwnership(token, afterExpiry, ENV)).toBeNull();
    });

    it('rejects malformed tokens', () => {
      expect(verifySupportChatOwnership('', NOW, ENV)).toBeNull();
      expect(verifySupportChatOwnership('no-dot', NOW, ENV)).toBeNull();
      expect(verifySupportChatOwnership('.', NOW, ENV)).toBeNull();
    });

    it('dedupes and caps bound session ids', () => {
      const many = Array.from(
        { length: SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS + 5 },
        (_, i) => `chat_${i}`
      );
      const token = signSupportChatOwnership(
        [...many, 'chat_0', 'chat_1'],
        NOW,
        ENV
      );
      const payload = verifySupportChatOwnership(token, NOW, ENV);
      expect(payload?.s).toHaveLength(SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS);
      // Keeps the most recent entries after overflow.
      expect(payload?.s[0]).toBe('chat_5');
      expect(payload?.s.at(-1)).toBe(
        `chat_${SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS + 4}`
      );
    });
  });

  describe('clientOwnsSupportChatSession — hijack resistance', () => {
    it('allows the original client cookie to resume its sessionId', () => {
      const token = signSupportChatOwnership(['chat_alice'], NOW, ENV);
      expect(
        clientOwnsSupportChatSession(token, 'chat_alice', NOW, ENV)
      ).toBe(true);
    });

    it('blocks a different client that only knows the sessionId (no cookie)', () => {
      // Attacker enumerates/guesses SupportChat.id but has no ownership cookie.
      expect(
        clientOwnsSupportChatSession(undefined, 'chat_alice', NOW, ENV)
      ).toBe(false);
      expect(clientOwnsSupportChatSession(null, 'chat_alice', NOW, ENV)).toBe(
        false
      );
      expect(clientOwnsSupportChatSession('', 'chat_alice', NOW, ENV)).toBe(
        false
      );
    });

    it('blocks a client whose cookie is bound to a different sessionId', () => {
      // Attacker has a legitimate cookie for their own chat, but supplies
      // victim's sessionId in the POST body.
      const attackerCookie = signSupportChatOwnership(
        ['chat_attacker'],
        NOW,
        ENV
      );
      expect(
        clientOwnsSupportChatSession(
          attackerCookie,
          'chat_victim',
          NOW,
          ENV
        )
      ).toBe(false);
    });

    it('blocks a cookie that was minted for the right id under a wrong secret', () => {
      const forged = signSupportChatOwnership(['chat_victim'], NOW, OTHER_ENV);
      expect(
        clientOwnsSupportChatSession(forged, 'chat_victim', NOW, ENV)
      ).toBe(false);
    });

    it('blocks empty sessionId even with a valid cookie', () => {
      const token = signSupportChatOwnership(['chat_alice'], NOW, ENV);
      expect(clientOwnsSupportChatSession(token, '', NOW, ENV)).toBe(false);
    });
  });

  describe('bindSupportChatSession', () => {
    it('mints a cookie that owns the new session when none exists', () => {
      const token = bindSupportChatSession(undefined, 'chat_new', NOW, ENV);
      expect(clientOwnsSupportChatSession(token, 'chat_new', NOW, ENV)).toBe(
        true
      );
    });

    it('merges a new session into an existing valid cookie', () => {
      const first = bindSupportChatSession(undefined, 'chat_a', NOW, ENV);
      const second = bindSupportChatSession(first, 'chat_b', NOW, ENV);
      expect(clientOwnsSupportChatSession(second, 'chat_a', NOW, ENV)).toBe(
        true
      );
      expect(clientOwnsSupportChatSession(second, 'chat_b', NOW, ENV)).toBe(
        true
      );
      // Still does not authorize an unbound id.
      expect(clientOwnsSupportChatSession(second, 'chat_c', NOW, ENV)).toBe(
        false
      );
    });

    it('replaces an invalid/forged existing cookie rather than trusting it', () => {
      const forged = signSupportChatOwnership(['chat_stolen'], NOW, OTHER_ENV);
      const rebound = bindSupportChatSession(forged, 'chat_legit', NOW, ENV);
      expect(clientOwnsSupportChatSession(rebound, 'chat_legit', NOW, ENV)).toBe(
        true
      );
      // Forged prior binding must not be carried forward under the real secret.
      expect(
        clientOwnsSupportChatSession(rebound, 'chat_stolen', NOW, ENV)
      ).toBe(false);
    });
  });

  describe('cookie attributes', () => {
    it('exports a stable httpOnly cookie name and secure attributes', () => {
      expect(SUPPORT_CHAT_OWNERSHIP_COOKIE).toBe('cos_support_chat');
      const prod = supportChatOwnershipCookieOptions({
        NODE_ENV: 'production',
      });
      expect(prod).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
      });
      expect(prod.maxAge).toBeGreaterThan(0);

      const dev = supportChatOwnershipCookieOptions({ NODE_ENV: 'development' });
      expect(dev.secure).toBe(false);
    });
  });
});
