/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Google Ads OAuth helpers — authorize URL, HMAC-signed CSRF state, redirect URI.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  GOOGLE_ADS_SCOPES,
  GOOGLE_OAUTH_AUTHORIZE_URL,
  getGoogleAdsClientId,
  type GoogleAdsEnv,
} from './config';
import { publicAppUrl } from '@/lib/public-app-url';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';

const STATE_TTL_MS = 15 * 60 * 1000;

function stateSecret(env: GoogleAdsEnv = process.env): string {
  return resolveSigningSecret(
    ['GOOGLE_ADS_CLIENT_SECRET', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'],
    'google-ads-oauth-dev-only',
    env
  );
}

export function googleAdsOAuthRedirectUri(
  env: GoogleAdsEnv = process.env
): string {
  const override = env.GOOGLE_ADS_REDIRECT_URI?.trim();
  if (override) return override;
  return publicAppUrl('/api/integrations/google-ads/callback');
}

export interface GoogleAdsOAuthStatePayload {
  /** Event slug for post-connect redirect (optional). */
  eventSlug?: string;
  /** Clerk user id that initiated connect. */
  clerkUserId?: string;
  /** Unix ms issued-at. */
  iat: number;
  /** CSRF nonce. */
  n: string;
}

export function signGoogleAdsOAuthState(
  payload: Omit<GoogleAdsOAuthStatePayload, 'iat' | 'n'> & {
    n?: string;
  },
  env: GoogleAdsEnv = process.env
): string {
  const full: GoogleAdsOAuthStatePayload = {
    eventSlug: payload.eventSlug,
    clerkUserId: payload.clerkUserId,
    iat: Date.now(),
    n: payload.n ?? Math.random().toString(36).slice(2, 12),
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString(
    'base64url'
  );
  const sig = createHmac('sha256', stateSecret(env))
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifyGoogleAdsOAuthState(
  state: string,
  env: GoogleAdsEnv = process.env
): GoogleAdsOAuthStatePayload | null {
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
    ) as GoogleAdsOAuthStatePayload;
    if (!parsed.iat || Date.now() - parsed.iat > STATE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildGoogleAdsAuthorizeUrl(input: {
  state: string;
  env?: GoogleAdsEnv;
  scopes?: string;
}): string | null {
  const env = input.env ?? process.env;
  const clientId = getGoogleAdsClientId(env);
  if (!clientId) return null;

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: googleAdsOAuthRedirectUri(env),
    state: input.state,
    scope: input.scopes ?? GOOGLE_ADS_SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return `${GOOGLE_OAUTH_AUTHORIZE_URL}?${params.toString()}`;
}
