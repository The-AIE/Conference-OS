/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #448 CFP external-reviewer magic-link invites.
 *
 * Invite tokens and post-claim session cookies use the repo's HMAC-signed
 * pattern (createHmac sha256 + base64url body.sig, timingSafeEqual verify),
 * same shape as LinkedIn/Meta OAuth state and preference tokens — not a
 * guessable row id. Single-use is enforced server-side via inviteTokenJti
 * on CfpReviewer (cleared on claim / remove).
 *
 * Auth choice (B13 + product): claim may complete without a Clerk account
 * by minting a scoped session cookie (event + reviewer only). Optional
 * Clerk sign-in with matching verified email still auto-links clerkUserId
 * for score accountability when the reviewer has (or creates) an account.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';

/** Invite magic-link TTL (14 days — email delivery window). */
export const CFP_REVIEWER_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Post-claim scoped session TTL (7 days). */
export const CFP_REVIEWER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** httpOnly cookie name for external reviewer scoped session. */
export const CFP_REVIEWER_SESSION_COOKIE = 'cos_cfp_reviewer_session';

/** Env bag for secrets (matches OAuth channel pattern; accepts process.env). */
export type CfpReviewerInviteEnv = Readonly<Record<string, string | undefined>>;

export interface CfpReviewerInvitePayload {
  /** CfpReviewer.id */
  rid: string;
  /** Event.id */
  eid: string;
  /** Single-use nonce stored on the row. */
  jti: string;
  /** Unix ms issued-at. */
  iat: number;
  kind: 'invite';
}

export interface CfpReviewerSessionPayload {
  rid: string;
  eid: string;
  jti: string;
  iat: number;
  kind: 'session';
}

function inviteSecret(env: CfpReviewerInviteEnv = process.env): string {
  return resolveSigningSecret(
    ['CFP_REVIEWER_INVITE_SECRET', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'],
    'cfp-reviewer-invite-dev-only',
    env
  );
}

function newJti(): string {
  return randomBytes(16).toString('base64url');
}

function signBody(body: string, env: CfpReviewerInviteEnv = process.env): string {
  return createHmac('sha256', inviteSecret(env)).update(body).digest('base64url');
}

function verifySig(
  body: string,
  sig: string,
  env: CfpReviewerInviteEnv = process.env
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
 * Mint a signed invite token for email. Caller stores `jti` + `expiresAt`
 * on CfpReviewer; raw token goes only in the email URL.
 */
export function issueCfpReviewerInviteToken(
  input: { reviewerId: string; eventId: string; jti?: string; now?: Date },
  env: CfpReviewerInviteEnv = process.env
): { token: string; jti: string; expiresAt: Date; iat: number } {
  const now = input.now ?? new Date();
  const iat = now.getTime();
  const jti = input.jti ?? newJti();
  const payload: CfpReviewerInvitePayload = {
    rid: input.reviewerId,
    eid: input.eventId,
    jti,
    iat,
    kind: 'invite',
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signBody(body, env);
  return {
    token: `${body}.${sig}`,
    jti,
    expiresAt: new Date(iat + CFP_REVIEWER_INVITE_TTL_MS),
    iat,
  };
}

/**
 * Verify invite token signature + shape + TTL. Does not check single-use
 * or REMOVED — caller compares jti to stored inviteTokenJti and status.
 */
export function verifyCfpReviewerInviteToken(
  token: string,
  env: CfpReviewerInviteEnv = process.env,
  now = new Date()
): CfpReviewerInvitePayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  if (!verifySig(body, sig, env)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<CfpReviewerInvitePayload>;
    if (parsed.kind !== 'invite') return null;
    if (
      typeof parsed.rid !== 'string' ||
      !parsed.rid ||
      typeof parsed.eid !== 'string' ||
      !parsed.eid ||
      typeof parsed.jti !== 'string' ||
      !parsed.jti ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    if (now.getTime() - parsed.iat > CFP_REVIEWER_INVITE_TTL_MS) return null;
    if (parsed.iat > now.getTime() + 60_000) return null; // clock skew
    return {
      rid: parsed.rid,
      eid: parsed.eid,
      jti: parsed.jti,
      iat: parsed.iat,
      kind: 'invite',
    };
  } catch {
    return null;
  }
}

/**
 * Mint a post-claim scoped session token (HMAC). Stored only in httpOnly cookie.
 */
export function issueCfpReviewerSessionToken(
  input: { reviewerId: string; eventId: string; jti?: string; now?: Date },
  env: CfpReviewerInviteEnv = process.env
): { token: string; jti: string; expiresAt: Date } {
  const now = input.now ?? new Date();
  const iat = now.getTime();
  const jti = input.jti ?? newJti();
  const payload: CfpReviewerSessionPayload = {
    rid: input.reviewerId,
    eid: input.eventId,
    jti,
    iat,
    kind: 'session',
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signBody(body, env);
  return {
    token: `${body}.${sig}`,
    jti,
    expiresAt: new Date(iat + CFP_REVIEWER_SESSION_TTL_MS),
  };
}

export function verifyCfpReviewerSessionToken(
  token: string,
  env: CfpReviewerInviteEnv = process.env,
  now = new Date()
): CfpReviewerSessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  if (!verifySig(body, sig, env)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<CfpReviewerSessionPayload>;
    if (parsed.kind !== 'session') return null;
    if (
      typeof parsed.rid !== 'string' ||
      !parsed.rid ||
      typeof parsed.eid !== 'string' ||
      !parsed.eid ||
      typeof parsed.jti !== 'string' ||
      !parsed.jti ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    if (now.getTime() - parsed.iat > CFP_REVIEWER_SESSION_TTL_MS) return null;
    if (parsed.iat > now.getTime() + 60_000) return null;
    return {
      rid: parsed.rid,
      eid: parsed.eid,
      jti: parsed.jti,
      iat: parsed.iat,
      kind: 'session',
    };
  } catch {
    return null;
  }
}

/** Synthetic scorer id for magic-session reviewers (no Clerk account). */
export function externalReviewerClerkId(reviewerId: string): string {
  return `cfp_ext_${reviewerId}`;
}

export function buildCfpReviewerClaimPath(
  eventSlug: string,
  rawToken: string
): string {
  // Token may contain characters safe in path when base64url; encodeURIComponent for safety.
  return `/events/${eventSlug}/reviewer-invite/${encodeURIComponent(rawToken)}`;
}

export function buildCfpReviewerClaimUrl(
  eventSlug: string,
  rawToken: string,
  appUrl?: string
): string {
  const base = (
    appUrl ||
    process.env.NEXT_PUBLIC_APP_URL ||
    'http://localhost:3000'
  ).replace(/\/$/, '');
  return `${base}${buildCfpReviewerClaimPath(eventSlug, rawToken)}`;
}

/**
 * Why a stored invite cannot be claimed. Returns null when the row is
 * claimable (caller still verifies HMAC payload jti match).
 */
export function cfpReviewerInviteUnavailableReason(input: {
  status: string;
  inviteTokenJti: string | null | undefined;
  inviteTokenExpiresAt: Date | string | null | undefined;
  inviteTokenUsedAt?: Date | string | null;
  eventId: string;
  expectedEventId: string;
  payloadJti?: string | null;
  now?: Date;
}): string | null {
  if (input.status === 'REMOVED') {
    return 'This reviewer invitation was revoked. Contact the event organizer.';
  }
  if (input.inviteTokenUsedAt) {
    return 'This invitation link has already been used. Ask the organizer for a new invite if you need access again.';
  }
  if (!input.inviteTokenJti) {
    return 'This invitation link is no longer valid. Ask the organizer for a new invite.';
  }
  if (input.eventId !== input.expectedEventId) {
    return 'This invitation link is invalid for this event.';
  }
  if (input.payloadJti && input.payloadJti !== input.inviteTokenJti) {
    return 'This invitation link is invalid or has been replaced. Ask the organizer for a new invite.';
  }
  if (input.inviteTokenExpiresAt) {
    const expires =
      input.inviteTokenExpiresAt instanceof Date
        ? input.inviteTokenExpiresAt
        : new Date(input.inviteTokenExpiresAt);
    const now = input.now ?? new Date();
    if (expires.getTime() <= now.getTime()) {
      return 'This invitation link has expired. Ask the organizer to re-invite you.';
    }
  }
  return null;
}

export function escapeHtmlForEmail(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildCfpReviewerInviteEmailHtml(input: {
  eventName: string;
  reviewerName: string | null;
  organizerName: string | null;
  claimUrl: string;
}): string {
  const greeting = input.reviewerName
    ? `Hi ${escapeHtmlForEmail(input.reviewerName)},`
    : 'Hello,';
  const fromLine = input.organizerName
    ? `${escapeHtmlForEmail(input.organizerName)} invited you`
    : 'You have been invited';
  return `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>${greeting}</p>
<p>${fromLine} to review CFP submissions for <strong>${escapeHtmlForEmail(input.eventName)}</strong>.</p>
<p>Open the secure link below to access your review queue for this event. No account is required; you may optionally sign in later with this email for a full profile.</p>
<p><a href="${escapeHtmlForEmail(input.claimUrl)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Open review queue</a></p>
<p style="font-size:14px;color:#555">Or copy this link: ${escapeHtmlForEmail(input.claimUrl)}</p>
<p style="font-size:12px;color:#888">This link is personal, single-use, and expires. Reviewers can score proposals; only organizers accept or decline talks.</p>
</body></html>`;
}

export function buildCfpReviewerInviteEmailText(input: {
  eventName: string;
  reviewerName: string | null;
  organizerName: string | null;
  claimUrl: string;
}): string {
  const greeting = input.reviewerName
    ? `Hi ${input.reviewerName},`
    : 'Hello,';
  const fromLine = input.organizerName
    ? `${input.organizerName} invited you`
    : 'You have been invited';
  return [
    greeting,
    '',
    `${fromLine} to review CFP submissions for ${input.eventName}.`,
    'Open the secure link below to access your review queue. No account is required.',
    '',
    `Open review queue: ${input.claimUrl}`,
    '',
    'This link is personal, single-use, and expires. Reviewers can score proposals; only organizers accept or decline talks.',
  ].join('\n');
}
