/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #74 B33: Web Push (VAPID) send path.
 *
 * Env-gated like every other integration — only DATABASE_URL is required to
 * run the app. When VAPID keys are missing, send degrades to
 * `{ success: false, skipped: true }` rather than throwing.
 *
 * Env:
 *   VAPID_PUBLIC_KEY   — URL-safe base64 application server public key
 *   VAPID_PRIVATE_KEY  — URL-safe base64 application server private key
 *   VAPID_SUBJECT      — optional contact (mailto: or https:); default mailto:ops@localhost
 *
 * No `web-push` npm dependency — VAPID JWT + RFC 8291 aes128gcm are implemented
 * with Node's built-in crypto (same posture as Twilio REST via fetch).
 */

import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  createSign,
  randomBytes,
} from 'node:crypto';
import { HttpUrlValidationError, normalizeOptionalHttpUrl } from '@/lib/url-validation';

/** Per-endpoint send deadline — one slow/hung push service must not stall
 * the caller (a user-facing action, or an Inngest step) indefinitely. */
const PUSH_SEND_TIMEOUT_MS = 8_000;

export type PushSubscriptionKeys = {
  p256dh: string;
  auth: string;
};

export type PushSubscriptionLike = {
  endpoint: string;
  keys: PushSubscriptionKeys;
  expirationTime?: number | null;
};

export type WebPushPayload = {
  title: string;
  body?: string;
  url?: string;
  icon?: string;
  badge?: string;
  tag?: string;
};

export type SendWebPushResult = {
  success: boolean;
  skipped?: boolean;
  statusCode?: number;
  /** True when the endpoint is gone (404/410) — caller should drop the row. */
  gone?: boolean;
  error?: string;
};

function trimEnv(name: string): string {
  return process.env[name]?.trim() ?? '';
}

export function getVapidPublicKey(): string {
  return trimEnv('VAPID_PUBLIC_KEY');
}

function getVapidPrivateKey(): string {
  return trimEnv('VAPID_PRIVATE_KEY');
}

function getVapidSubject(): string {
  const subject = trimEnv('VAPID_SUBJECT');
  if (subject.startsWith('mailto:') || subject.startsWith('https://')) {
    return subject;
  }
  return 'mailto:ops@localhost';
}

/** True when both VAPID keys are present and non-empty. */
export function isWebPushConfigured(): boolean {
  return Boolean(getVapidPublicKey() && getVapidPrivateKey());
}

function base64UrlToBuffer(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const pad =
    normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function bufferToBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** Convert an ASN.1 DER ECDSA signature to a 64-byte r||s JOSE signature. */
function derEcdsaToJose(der: Buffer): Buffer {
  let offset = 2;
  if (der[0] !== 0x30) throw new Error('Invalid DER signature');
  if (der[1] & 0x80) {
    const n = der[1] & 0x7f;
    offset = 2 + n;
  }
  if (der[offset] !== 0x02) throw new Error('Invalid DER signature (r)');
  const rLen = der[offset + 1];
  let r = der.subarray(offset + 2, offset + 2 + rLen);
  offset = offset + 2 + rLen;
  if (der[offset] !== 0x02) throw new Error('Invalid DER signature (s)');
  const sLen = der[offset + 1];
  let s = der.subarray(offset + 2, offset + 2 + sLen);
  while (r.length > 32 && r[0] === 0) r = r.subarray(1);
  while (s.length > 32 && s[0] === 0) s = s.subarray(1);
  if (r.length > 32 || s.length > 32) {
    throw new Error('Invalid ECDSA component length');
  }
  const out = Buffer.alloc(64);
  r.copy(out, 32 - r.length);
  s.copy(out, 64 - s.length);
  return out;
}

function createVapidJwt(audience: string): string {
  const privateKeyRaw = base64UrlToBuffer(getVapidPrivateKey());
  if (privateKeyRaw.length !== 32) {
    throw new Error('VAPID_PRIVATE_KEY must be a 32-byte URL-safe base64 key');
  }

  const publicKeyRaw = base64UrlToBuffer(getVapidPublicKey());
  if (publicKeyRaw.length !== 65 || publicKeyRaw[0] !== 0x04) {
    throw new Error(
      'VAPID_PUBLIC_KEY must be an uncompressed P-256 point (65 bytes)'
    );
  }

  const x = bufferToBase64Url(publicKeyRaw.subarray(1, 33));
  const y = bufferToBase64Url(publicKeyRaw.subarray(33, 65));
  const d = bufferToBase64Url(privateKeyRaw);

  const privateKey = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d, x, y },
    format: 'jwk',
  });

  const header = bufferToBase64Url(
    Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  );
  const now = Math.floor(Date.now() / 1000);
  const payload = bufferToBase64Url(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp: now + 12 * 60 * 60,
        sub: getVapidSubject(),
      })
    )
  );
  const unsigned = `${header}.${payload}`;

  const signer = createSign('SHA256');
  signer.update(unsigned);
  signer.end();
  const derSig = signer.sign(privateKey);
  return `${unsigned}.${bufferToBase64Url(derEcdsaToJose(derSig))}`;
}

function hkdf(
  salt: Buffer,
  ikm: Buffer,
  info: Buffer,
  length: number
): Buffer {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  let t = Buffer.alloc(0);
  const okm = Buffer.alloc(length);
  let offset = 0;
  let counter = 1;
  while (offset < length) {
    t = createHmac('sha256', prk)
      .update(Buffer.concat([t, info, Buffer.from([counter])]))
      .digest();
    const take = Math.min(t.length, length - offset);
    t.copy(okm, offset, 0, take);
    offset += take;
    counter += 1;
  }
  return okm;
}

/**
 * Encrypt a UTF-8 payload for a browser push subscription (RFC 8291 aes128gcm).
 */
export function encryptWebPushPayload(
  subscription: PushSubscriptionLike,
  plaintext: string
): { body: Buffer; contentEncoding: 'aes128gcm' } {
  const userPublic = base64UrlToBuffer(subscription.keys.p256dh);
  const userAuth = base64UrlToBuffer(subscription.keys.auth);
  if (userPublic.length !== 65 || userPublic[0] !== 0x04) {
    throw new Error('Invalid subscription p256dh key');
  }
  if (userAuth.length !== 16) {
    throw new Error('Invalid subscription auth secret');
  }

  const localEcdh = createECDH('prime256v1');
  localEcdh.generateKeys();
  const localPublic = localEcdh.getPublicKey(null, 'uncompressed') as Buffer;
  const sharedSecret = localEcdh.computeSecret(userPublic) as Buffer;

  const salt = randomBytes(16);
  const authInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'ascii'),
    userPublic,
    localPublic,
  ]);
  const ikm = hkdf(userAuth, sharedSecret, authInfo, 32);

  const contentEncryptionKey = hkdf(
    salt,
    ikm,
    Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'),
    16
  );
  const nonce = hkdf(
    salt,
    ikm,
    Buffer.from('Content-Encoding: nonce\0', 'ascii'),
    12
  );

  const padded = Buffer.concat([
    Buffer.from(plaintext, 'utf8'),
    Buffer.from([2]),
  ]);
  const cipher = createCipheriv('aes-128-gcm', contentEncryptionKey, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();
  const encryptedRecord = Buffer.concat([ciphertext, tag]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const body = Buffer.concat([
    salt,
    rs,
    Buffer.from([localPublic.length]),
    localPublic,
    encryptedRecord,
  ]);

  return { body, contentEncoding: 'aes128gcm' };
}

function audienceFromEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  return `${url.protocol}//${url.host}`;
}

/**
 * Send a web push notification to a single subscription.
 * When VAPID is unconfigured, returns skipped without throwing.
 */
export async function sendWebPush(
  subscription: PushSubscriptionLike,
  payload: WebPushPayload
): Promise<SendWebPushResult> {
  if (!isWebPushConfigured()) {
    return {
      success: false,
      skipped: true,
      error:
        'Web push is not configured (set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY)',
    };
  }

  // SSRF hardening: a push subscription's `endpoint` is client-supplied
  // (stored by `/api/push/subscribe`, no allowlist of push-service
  // origins — legitimate browsers use many, e.g. fcm.googleapis.com,
  // updates.push.services.mozilla.com, *.notify.windows.com), and this is
  // the ONE place the app makes an outbound `fetch()` to it. Reuse the
  // codebase's existing public-hostname check (rejects raw IP literals —
  // including hex/octal-obfuscated ones — and localhost/internal/.local/
  // home.arpa names) rather than trusting the naive `https://` prefix
  // check this used to be. Real DNS-rebinding (a public-looking hostname
  // whose DNS record resolves to a private IP at request time) is a
  // separate, deeper residual risk this does not close — see #(follow-up).
  let endpoint: string;
  try {
    const normalized = normalizeOptionalHttpUrl(subscription.endpoint, {
      label: 'Push endpoint',
      kind: 'image', // enforces https-only, which the image-URL validator already requires
    });
    if (!normalized) {
      return { success: false, error: 'Invalid push endpoint' };
    }
    endpoint = normalized;
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof HttpUrlValidationError
          ? error.message
          : 'Invalid push endpoint',
    };
  }

  try {
    const audience = audienceFromEndpoint(endpoint);
    const jwt = createVapidJwt(audience);
    const publicKey = getVapidPublicKey();
    const json = JSON.stringify({
      title: payload.title,
      body: payload.body ?? '',
      url: payload.url ?? '/',
      icon: payload.icon ?? '/icons/icon-192.png',
      badge: payload.badge ?? '/icons/icon-192.png',
      tag: payload.tag,
    });
    const { body, contentEncoding } = encryptWebPushPayload(subscription, json);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${publicKey}`,
        TTL: '86400',
        Urgency: 'normal',
        'Content-Encoding': contentEncoding,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.length),
      },
      // Uint8Array is a valid BodyInit; Node Buffer is not under strict DOM types.
      body: new Uint8Array(body),
      // Never follow a redirect: an attacker-controlled or compromised
      // endpoint could otherwise 30x this request toward a private/
      // internal target the pre-request hostname check already rejected.
      redirect: 'manual',
      signal: AbortSignal.timeout(PUSH_SEND_TIMEOUT_MS),
    });

    if (res.status === 201 || res.status === 200 || res.status === 204) {
      return { success: true, statusCode: res.status };
    }

    if (res.status === 404 || res.status === 410) {
      return {
        success: false,
        statusCode: res.status,
        gone: true,
        error: `Push endpoint gone (${res.status})`,
      };
    }

    // `redirect: 'manual'` returns the raw 3xx (Node/undici) or, in a
    // browser-like runtime, an opaque status-0 response — treat both as a
    // rejected send rather than ever following the redirect.
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
      return {
        success: false,
        statusCode: res.status,
        error: 'Push endpoint attempted a redirect; refusing to follow it',
      };
    }

    const text = await res.text().catch(() => '');
    return {
      success: false,
      statusCode: res.status,
      error: text
        ? `Push service rejected delivery (${res.status}): ${text.slice(0, 200)}`
        : `Push service rejected delivery (${res.status})`,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Web push send failed',
    };
  }
}

/**
 * Validate that a public key parses as an uncompressed P-256 point.
 * Used by unit tests and the vapid-key route.
 */
export function isValidVapidPublicKey(value: string): boolean {
  try {
    const buf = base64UrlToBuffer(value.trim());
    return buf.length === 65 && buf[0] === 0x04;
  } catch {
    return false;
  }
}

/** Exported for unit tests. */
export function __testOnly_createVapidJwt(audience: string): string {
  return createVapidJwt(audience);
}

export function __testOnly_base64UrlToBuffer(value: string): Buffer {
  return base64UrlToBuffer(value);
}
