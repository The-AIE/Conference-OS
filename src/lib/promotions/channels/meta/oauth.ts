/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Meta Marketing OAuth helpers — authorize URL, HMAC-signed CSRF state, redirect.
 * Same security pattern as LinkedIn (#440): HMAC-SHA256 + timingSafeEqual + TTL.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  META_ADS_SCOPES,
  META_OAUTH_AUTHORIZE_URL,
  getMetaAppId,
  type MetaEnv,
} from './config';
import { publicAppUrl } from '@/lib/public-app-url';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';

const STATE_TTL_MS = 15 * 60 * 1000;

function stateSecret(env: MetaEnv = process.env): string {
  return resolveSigningSecret(
    [
      'META_APP_SECRET',
      'FACEBOOK_APP_SECRET',
      'NEXTAUTH_SECRET',
      'CLERK_SECRET_KEY',
    ],
    'meta-oauth-dev-only',
    env
  );
}

export function metaOAuthRedirectUri(env: MetaEnv = process.env): string {
  const override = env.META_REDIRECT_URI?.trim();
  if (override) return override;
  return publicAppUrl('/api/integrations/meta/callback');
}

export interface MetaOAuthStatePayload {
  /** Event slug for post-connect redirect (optional). */
  eventSlug?: string;
  /** Clerk user id that initiated connect. */
  clerkUserId?: string;
  /** Unix ms issued-at. */
  iat: number;
  /** CSRF nonce. */
  n: string;
}

export function signMetaOAuthState(
  payload: Omit<MetaOAuthStatePayload, 'iat' | 'n'> & {
    n?: string;
  },
  env: MetaEnv = process.env
): string {
  const full: MetaOAuthStatePayload = {
    eventSlug: payload.eventSlug,
    clerkUserId: payload.clerkUserId,
    iat: Date.now(),
    n: payload.n ?? Math.random().toString(36).slice(2, 12),
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = createHmac('sha256', stateSecret(env))
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifyMetaOAuthState(
  state: string,
  env: MetaEnv = process.env
): MetaOAuthStatePayload | null {
  const [body, sig] = state.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', stateSecret(env))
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
    ) as MetaOAuthStatePayload;
    if (!parsed.iat || Date.now() - parsed.iat > STATE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildMetaAuthorizeUrl(input: {
  state: string;
  env?: MetaEnv;
  scopes?: string;
}): string | null {
  const env = input.env ?? process.env;
  const appId = getMetaAppId(env);
  if (!appId) return null;

  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: metaOAuthRedirectUri(env),
    state: input.state,
    scope: input.scopes ?? META_ADS_SCOPES,
    response_type: 'code',
  });
  return `${META_OAUTH_AUTHORIZE_URL}?${params.toString()}`;
}
