/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Support-chat session ownership (#508).
 *
 * The public `/api/support/chat` endpoint accepts a client-supplied
 * `sessionId` so multi-turn chats can resume. Matching `eventId` alone is not
 * enough: anyone who guesses/enumerates another visitor's `SupportChat.id`
 * could read and continue that chat.
 *
 * Fix: bind each session to an httpOnly cookie holding an HMAC-signed list of
 * session ids the browser is allowed to resume. Signature algorithm matches
 * the repo's OAuth-state pattern:
 *   createHmac('sha256', secret).update(body).digest('base64url')
 * verified with timingSafeEqual.
 *
 * Anonymous visitors get the signed cookie only. Authenticated (Clerk) users
 * use the same cookie path — the chat widget is public and does not require
 * sign-in; the cookie is the ownership proof for both.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';

/** Cookie that carries the signed ownership token. */
export const SUPPORT_CHAT_OWNERSHIP_COOKIE = 'cos_support_chat';

/** Cookie Max-Age and token TTL: 30 days. */
export const SUPPORT_CHAT_OWNERSHIP_MAX_AGE_SEC = 60 * 60 * 24 * 30;
export const SUPPORT_CHAT_OWNERSHIP_TTL_MS =
  SUPPORT_CHAT_OWNERSHIP_MAX_AGE_SEC * 1000;

/** Cap bound sessions so the cookie stays well under browser size limits. */
export const SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS = 32;

export type SupportChatOwnershipPayload = {
  /** Bound SupportChat primary keys (returned to clients as sessionId). */
  s: string[];
  /** Unix ms issued-at. */
  iat: number;
};

export type SupportChatCookieEnv = {
  SUPPORT_CHAT_SECRET?: string;
  NEXTAUTH_SECRET?: string;
  CLERK_SECRET_KEY?: string;
  NODE_ENV?: string;
};

function ownershipSecret(env: SupportChatCookieEnv = process.env): string {
  return resolveSigningSecret(
    ['SUPPORT_CHAT_SECRET', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'],
    'support-chat-dev-only',
    env
  );
}

function uniqueSessionIds(sessionIds: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of sessionIds) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  // Keep the most recent bindings if we overflow the cap.
  if (out.length > SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS) {
    return out.slice(out.length - SUPPORT_CHAT_OWNERSHIP_MAX_SESSIONS);
  }
  return out;
}

/**
 * Sign a list of support-chat session ids into an opaque ownership token.
 */
export function signSupportChatOwnership(
  sessionIds: string[],
  now = Date.now(),
  env: SupportChatCookieEnv = process.env
): string {
  const full: SupportChatOwnershipPayload = {
    s: uniqueSessionIds(sessionIds),
    iat: now,
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = createHmac('sha256', ownershipSecret(env))
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

/**
 * Verify an ownership token. Returns the payload, or null if invalid/expired
 * or the signature does not match (constant-time compare).
 */
export function verifySupportChatOwnership(
  token: string,
  now = Date.now(),
  env: SupportChatCookieEnv = process.env
): SupportChatOwnershipPayload | null {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;

  const expected = createHmac('sha256', ownershipSecret(env))
    .update(body)
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as SupportChatOwnershipPayload;
    if (!parsed || typeof parsed.iat !== 'number') return null;
    if (now - parsed.iat > SUPPORT_CHAT_OWNERSHIP_TTL_MS) return null;
    if (!Array.isArray(parsed.s)) return null;
    const s = parsed.s.filter((id): id is string => typeof id === 'string' && id.length > 0);
    return { s, iat: parsed.iat };
  } catch {
    return null;
  }
}

/**
 * True when the cookie token proves ownership of `sessionId`.
 * A missing/forged/expired cookie never authorizes resume.
 */
export function clientOwnsSupportChatSession(
  token: string | undefined | null,
  sessionId: string,
  now = Date.now(),
  env: SupportChatCookieEnv = process.env
): boolean {
  if (!token || !sessionId) return false;
  const payload = verifySupportChatOwnership(token, now, env);
  if (!payload) return false;
  return payload.s.includes(sessionId);
}

/**
 * Merge `sessionId` into an existing ownership cookie (or mint a new one).
 * Used when a chat is first created so subsequent requests from this browser
 * can resume it.
 */
export function bindSupportChatSession(
  existingToken: string | undefined | null,
  sessionId: string,
  now = Date.now(),
  env: SupportChatCookieEnv = process.env
): string {
  const existing = existingToken
    ? verifySupportChatOwnership(existingToken, now, env)
    : null;
  const ids = existing ? [...existing.s] : [];
  if (!ids.includes(sessionId)) ids.push(sessionId);
  return signSupportChatOwnership(ids, now, env);
}

/** Cookie attributes for the ownership token. */
export function supportChatOwnershipCookieOptions(
  env: SupportChatCookieEnv = process.env
): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SUPPORT_CHAT_OWNERSHIP_MAX_AGE_SEC,
  };
}
