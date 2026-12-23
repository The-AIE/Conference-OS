/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Short-lived HMAC confirmation capability for the public registration
 * confirmation page.
 *
 * Bare Registration.id is not a secret and must not be the only capability
 * that reveals attendee PII (name, email, phone, ticket, discount).
 *
 * Token format: base64url(JSON).hmac-sha256-base64url
 * Payload: { kind: "confirm", rid, es, exp, tc? } (legacy tc omitted means zero)
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';

/** Default capability TTL: 30 days (email deep-links + checkout return). */
export const CONFIRMATION_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type ConfirmationTokenEnv = Readonly<Record<string, string | undefined>>;

export type ConfirmationTokenPayload = {
  kind: 'confirm';
  /** Registration.transferCount; legacy tokens represent never-transferred tickets. */
  tc?: number;
  /** Registration.id */
  rid: string;
  /** Event slug the token is scoped to */
  es: string;
  /** Unix ms expiry */
  exp: number;
};

function confirmSecret(env: ConfirmationTokenEnv = process.env): string {
  return resolveSigningSecret(
    ['CONFIRMATION_TOKEN_SECRET', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'],
    'confirmation-token-dev-only',
    env
  );
}

function signBody(body: string, env: ConfirmationTokenEnv = process.env): string {
  return createHmac('sha256', confirmSecret(env)).update(body).digest('base64url');
}

function verifySig(
  body: string,
  sig: string,
  env: ConfirmationTokenEnv = process.env
): boolean {
  const expected = signBody(body, env);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Issue a signed confirmation capability for one registration on one event.
 * Returns null when inputs are empty.
 */
export function issueConfirmationToken(
  registrationId: string,
  eventSlug: string,
  now = Date.now(),
  ttlMs = CONFIRMATION_TOKEN_TTL_MS,
  env: ConfirmationTokenEnv = process.env,
  transferCount: number | null = 0
): string | null {
  const rid = registrationId?.trim();
  const es = eventSlug?.trim();
  if (!rid || !es) return null;
  const tc = transferCount ?? 0;
  if (!Number.isSafeInteger(tc) || tc < 0) return null;

  const payload: ConfirmationTokenPayload = {
    kind: 'confirm',
    rid,
    es,
    exp: now + ttlMs,
    ...(tc > 0 ? { tc } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signBody(body, env);
  return `${body}.${sig}`;
}

/**
 * HttpOnly cookie that holds the signed confirmation token for one
 * registration. The cookie value is the HMAC token, never a bare owner id.
 */
export function confirmationCapabilityCookieName(registrationId: string): string {
  return `cos_confirm_${registrationId.trim()}`;
}

/**
 * True when `token` is a valid confirmation capability for this registration
 * on this event. Rejects missing, unsigned, wrong-event, and wrong-id tokens.
 */
export function confirmationTokenProvesRegistration(
  token: string | null | undefined,
  eventSlug: string,
  registrationId: string,
  now = Date.now(),
  env: ConfirmationTokenEnv = process.env,
  transferCount: number | null = 0
): boolean {
  if (!token || !registrationId.trim()) return false;
  const payload = verifyConfirmationToken(token, eventSlug, now, env);
  return payload?.rid === registrationId && (payload.tc ?? 0) === (transferCount ?? 0);
}

/**
 * Verify signature, shape, expiry, and event-slug scope. Consumers must also
 * compare tc (missing means zero) to the current registration transferCount.
 * Constant-time signature compare. Returns payload or null.
 */
export function verifyConfirmationToken(
  token: string,
  expectedEventSlug: string,
  now = Date.now(),
  env: ConfirmationTokenEnv = process.env
): ConfirmationTokenPayload | null {
  if (!token || typeof token !== 'string' || !expectedEventSlug) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  if (!verifySig(body, sig, env)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<ConfirmationTokenPayload>;
    if (parsed.kind !== 'confirm') return null;
    if (parsed.tc !== undefined && (!Number.isSafeInteger(parsed.tc) || parsed.tc < 0)) return null;
    if (typeof parsed.rid !== 'string' || !parsed.rid.trim()) return null;
    if (typeof parsed.es !== 'string' || !parsed.es.trim()) return null;
    if (typeof parsed.exp !== 'number') return null;
    if (parsed.es !== expectedEventSlug) return null;
    if (parsed.exp <= now) return null;
    // Reject far-future issued tokens (clock skew / tamper).
    if (parsed.exp > now + CONFIRMATION_TOKEN_TTL_MS + 60_000) return null;
    return {
      kind: 'confirm',
      rid: parsed.rid.trim(),
      es: parsed.es.trim(),
      exp: parsed.exp,
      ...(parsed.tc !== undefined ? { tc: parsed.tc } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Build the public confirmation URL with a signed capability token.
 * Prefer this over bare registrationId query params.
 */
export function buildConfirmationUrl(
  eventSlug: string,
  registrationId: string,
  options: {
    baseUrl?: string;
    transferCount?: number | null;
    now?: number;
    env?: ConfirmationTokenEnv;
  } = {}
): string {
  const token = issueConfirmationToken(
    registrationId,
    eventSlug,
    options.now,
    CONFIRMATION_TOKEN_TTL_MS,
    options.env,
    options.transferCount
  );
  const path = `/events/${eventSlug}/confirmation`;
  if (!token) {
    // Fail closed: never emit a bare registrationId capability.
    return path;
  }
  const qs = `token=${encodeURIComponent(token)}`;
  if (options.baseUrl) {
    return `${options.baseUrl.replace(/\/$/, '')}${path}?${qs}`;
  }
  return `${path}?${qs}`;
}
