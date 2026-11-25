/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash, randomBytes, randomInt } from 'node:crypto';

/** Email confirmation link lifetime (48 hours). */
export const EMAIL_VERIFY_LIFETIME_MS = 48 * 60 * 60 * 1000;

/** Phone SMS code lifetime (15 minutes). */
export const PHONE_VERIFY_LIFETIME_MS = 15 * 60 * 1000;

/** Minimum gap between resend attempts for the same channel. */
export const VERIFY_RESEND_COOLDOWN_MS = 60 * 1000;

const EMAIL_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const PHONE_CODE_SHAPE = /^\d{6}$/;

export type VerifyOutcome =
  | 'ok'
  | 'invalid'
  | 'expired'
  | 'already_verified'
  | 'reused';

export function hashVerifySecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function isEmailVerifyTokenShape(token: string): boolean {
  return EMAIL_TOKEN_SHAPE.test(token);
}

export function isPhoneVerifyCodeShape(code: string): boolean {
  return PHONE_CODE_SHAPE.test(code.trim());
}

export function issueEmailVerifyToken(now = new Date()) {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: hashVerifySecret(token),
    expiresAt: new Date(now.getTime() + EMAIL_VERIFY_LIFETIME_MS),
  };
}

export function issuePhoneVerifyCode(now = new Date()) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  return {
    code,
    codeHash: hashVerifySecret(code),
    expiresAt: new Date(now.getTime() + PHONE_VERIFY_LIFETIME_MS),
  };
}

/**
 * Pure decision for an email verification attempt.
 * `reused` covers a cleared token after a successful verify (hash null + already verified).
 */
export function evaluateEmailVerification(input: {
  storedHash: string | null | undefined;
  expiresAt: Date | null | undefined;
  verifiedAt: Date | null | undefined;
  providedToken: string;
  now?: Date;
}): VerifyOutcome {
  if (input.verifiedAt) return 'already_verified';
  if (!isEmailVerifyTokenShape(input.providedToken)) return 'invalid';
  if (!input.storedHash) return 'reused';
  if (hashVerifySecret(input.providedToken) !== input.storedHash) return 'invalid';
  const now = input.now ?? new Date();
  if (!input.expiresAt || input.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'ok';
}

/**
 * Pure decision for a phone code verification attempt.
 */
export function evaluatePhoneVerification(input: {
  storedHash: string | null | undefined;
  expiresAt: Date | null | undefined;
  verifiedAt: Date | null | undefined;
  providedCode: string;
  now?: Date;
}): VerifyOutcome {
  if (input.verifiedAt) return 'already_verified';
  const code = input.providedCode.trim();
  if (!isPhoneVerifyCodeShape(code)) return 'invalid';
  if (!input.storedHash) return 'reused';
  if (hashVerifySecret(code) !== input.storedHash) return 'invalid';
  const now = input.now ?? new Date();
  if (!input.expiresAt || input.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'ok';
}

/**
 * A signed-in attendee may only manage verification for their own registration.
 * Anonymous (unauthenticated) actors are allowed only when the registration was
 * created without a real Clerk user (anon_* clerkUserId) — the confirmation page
 * + unguessable registration id is the capability boundary in that case.
 *
 * A signed-in actor who later authenticates may still manage an `anon_*` row
 * when `provenAnonymousOwnerId` matches that row. That id must come from
 * HMAC-verified proof this browser already holds (confirmation cookie/token),
 * never from a bare client-supplied owner id.
 */
export function canAccessRegistrationAsOwner(input: {
  /** Null for imported attendees (EventBrite/CSV) that never had a Clerk account. */
  registrationClerkUserId: string | null;
  actorClerkUserId: string | null | undefined;
  /**
   * HMAC-verified anonymous owner id for this registration. Optional; omitting
   * it preserves the signed-in exact-match rule.
   */
  provenAnonymousOwnerId?: string | null;
}): boolean {
  const actor = input.actorClerkUserId?.trim() || null;
  const owner = input.registrationClerkUserId;
  const provenAnon = input.provenAnonymousOwnerId?.trim() || null;
  if (actor) {
    if (owner != null && owner === actor) return true;
    return (
      provenAnon != null &&
      owner != null &&
      owner.startsWith("anon_") &&
      provenAnon === owner
    );
  }
  // Unauthenticated: only registrations without a real Clerk owner — either
  // historical anon_* ids or null (EventBrite import, #1142). The confirmation
  // page + unguessable registration id is the capability boundary.
  if (owner == null || owner === "") return true;
  return owner.startsWith("anon_");
}

export function buildEmailVerifyUrl(
  origin: string,
  eventSlug: string,
  token: string
): string {
  const base = origin.replace(/\/$/, '');
  return `${base}/events/${encodeURIComponent(eventSlug)}/verify/email?token=${encodeURIComponent(token)}`;
}

export function escapeVerifyEmailHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function verifyOutcomeMessage(
  channel: 'email' | 'phone',
  outcome: VerifyOutcome
): string {
  switch (outcome) {
    case 'ok':
      return channel === 'email'
        ? 'Your email address is verified.'
        : 'Your phone number is verified.';
    case 'already_verified':
      return channel === 'email'
        ? 'This email address is already verified.'
        : 'This phone number is already verified.';
    case 'expired':
      return channel === 'email'
        ? 'This verification link has expired. Request a new one from your confirmation page.'
        : 'This verification code has expired. Request a new code.';
    case 'reused':
      return channel === 'email'
        ? 'This verification link has already been used.'
        : 'This verification code has already been used.';
    case 'invalid':
    default:
      return channel === 'email'
        ? 'This verification link is invalid.'
        : 'That verification code is incorrect.';
  }
}
