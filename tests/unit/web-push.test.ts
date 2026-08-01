/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createECDH, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __testOnly_base64UrlToBuffer,
  __testOnly_createVapidJwt,
  encryptWebPushPayload,
  getVapidPublicKey,
  isValidVapidPublicKey,
  isWebPushConfigured,
  sendWebPush,
} from '@/lib/web-push';

function bufferToBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** Generate a real P-256 VAPID key pair for tests. */
function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwkPriv = privateKey.export({ format: 'jwk' }) as {
    d?: string;
    x?: string;
    y?: string;
  };
  const jwkPub = publicKey.export({ format: 'jwk' }) as {
    x?: string;
    y?: string;
  };
  if (!jwkPriv.d || !jwkPub.x || !jwkPub.y) {
    throw new Error('Failed to export VAPID test keys');
  }
  const x = __testOnly_base64UrlToBuffer(jwkPub.x);
  const y = __testOnly_base64UrlToBuffer(jwkPub.y);
  const uncompressed = Buffer.concat([Buffer.from([0x04]), x, y]);
  return {
    publicKey: bufferToBase64Url(uncompressed),
    privateKey: jwkPriv.d,
  };
}

function generateSubscriptionKeys(): {
  p256dh: string;
  auth: string;
  endpoint: string;
} {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const p256dh = bufferToBase64Url(
    ecdh.getPublicKey(null, 'uncompressed') as Buffer
  );
  const auth = bufferToBase64Url(Buffer.from('0123456789abcdef'));
  return {
    p256dh,
    auth,
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-endpoint-xyz',
  };
}

describe('web-push (#74)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is unconfigured when VAPID keys are missing', () => {
    expect(isWebPushConfigured()).toBe(false);
    expect(getVapidPublicKey()).toBe('');
  });

  it('sendWebPush skips when unconfigured', async () => {
    const sub = generateSubscriptionKeys();
    const result = await sendWebPush(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      { title: 'Hello' }
    );
    expect(result.success).toBe(false);
    expect(result.skipped).toBe(true);
  });

  it('validates uncompressed P-256 public keys', () => {
    const keys = generateVapidKeys();
    expect(isValidVapidPublicKey(keys.publicKey)).toBe(true);
    expect(isValidVapidPublicKey('not-a-key')).toBe(false);
  });

  it('creates a three-part VAPID JWT when keys are set', () => {
    const keys = generateVapidKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = 'mailto:test@example.com';
    expect(isWebPushConfigured()).toBe(true);

    const jwt = __testOnly_createVapidJwt('https://fcm.googleapis.com');
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const payload = JSON.parse(
      Buffer.from(
        parts[1].replace(/-/g, '+').replace(/_/g, '/'),
        'base64'
      ).toString('utf8')
    ) as { aud: string; sub: string };
    expect(payload.aud).toBe('https://fcm.googleapis.com');
    expect(payload.sub).toBe('mailto:test@example.com');
  });

  it('encrypts a payload into an aes128gcm body', () => {
    const sub = generateSubscriptionKeys();
    const { body, contentEncoding } = encryptWebPushPayload(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify({ title: 'Test', body: 'Hello' })
    );
    expect(contentEncoding).toBe('aes128gcm');
    // salt(16) + rs(4) + idlen(1) + keyid(65) + ciphertext+tag
    expect(body.length).toBeGreaterThan(16 + 4 + 1 + 65 + 16);
    expect(body[16 + 4]).toBe(65); // idlen
  });

  it('POSTs an encrypted body to the push endpoint when configured', async () => {
    const keys = generateVapidKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;

    const sub = generateSubscriptionKeys();
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendWebPush(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      { title: 'Session reminder', body: 'Starts in 15 minutes', url: '/me' }
    );

    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(201);
    expect(fetchMock).toHaveBeenCalledOnce();
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const [url, init] = call;
    expect(url).toBe(sub.endpoint);
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers.Authorization).toMatch(/^vapid t=/);
  });

  it('marks 410 responses as gone', async () => {
    const keys = generateVapidKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    const sub = generateSubscriptionKeys();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Gone', { status: 410 }))
    );

    const result = await sendWebPush(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      { title: 'x' }
    );
    expect(result.success).toBe(false);
    expect(result.gone).toBe(true);
  });

  describe('SSRF hardening on the stored endpoint', () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));

    beforeEach(() => {
      const keys = generateVapidKeys();
      process.env.VAPID_PUBLIC_KEY = keys.publicKey;
      process.env.VAPID_PRIVATE_KEY = keys.privateKey;
      fetchMock.mockClear();
      vi.stubGlobal('fetch', fetchMock);
    });

    async function expectRejectedWithoutFetching(endpoint: string) {
      const sub = generateSubscriptionKeys();
      const result = await sendWebPush(
        { endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        { title: 'x' }
      );
      expect(result.success).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    }

    it('rejects a raw IPv4 literal endpoint without ever calling fetch', async () => {
      await expectRejectedWithoutFetching('https://127.0.0.1/steal');
    });

    it('rejects a decimal-obfuscated IPv4 literal endpoint without ever calling fetch', async () => {
      await expectRejectedWithoutFetching('https://2130706433/steal');
    });

    it('rejects a localhost endpoint without ever calling fetch', async () => {
      await expectRejectedWithoutFetching('https://localhost/steal');
    });

    it('rejects a .local mDNS endpoint without ever calling fetch', async () => {
      await expectRejectedWithoutFetching('https://printer.local/steal');
    });

    it('rejects a .internal endpoint without ever calling fetch', async () => {
      await expectRejectedWithoutFetching('https://vault.internal/steal');
    });

    it('rejects a plain http (not https) endpoint without ever calling fetch', async () => {
      await expectRejectedWithoutFetching('http://fcm.googleapis.com/fcm/send/x');
    });

    it('never follows a redirect response', async () => {
      fetchMock.mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { Location: 'https://169.254.169.254/latest/meta-data/' },
        })
      );
      const sub = generateSubscriptionKeys();
      const result = await sendWebPush(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        { title: 'x' }
      );
      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(302);
      // Exactly one call — a redirect is reported, never followed with a
      // second request to whatever Location pointed at.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('requests redirect: manual and an abort signal on every send', async () => {
      const sub = generateSubscriptionKeys();
      await sendWebPush(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        { title: 'x' }
      );
      const [, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });
  });
});
