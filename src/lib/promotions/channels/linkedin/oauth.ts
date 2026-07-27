/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * LinkedIn Marketing OAuth helpers — authorize URL, state, redirect URI.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  LINKEDIN_MARKETING_SCOPES,
  LINKEDIN_OAUTH_AUTHORIZE_URL,
  getLinkedInClientId,
  type LinkedInEnv,
} from './config';
import { publicAppUrl } from '@/lib/public-app-url';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';

const STATE_TTL_MS = 15 * 60 * 1000;

function stateSecret(env: LinkedInEnv = process.env): string {
  return resolveSigningSecret(
    ['LINKEDIN_CLIENT_SECRET', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'],
    'linkedin-oauth-dev-only',
    env
  );
}

export function linkedInOAuthRedirectUri(
  env: LinkedInEnv = process.env
): string {
  const override = env.LINKEDIN_REDIRECT_URI?.trim();
  if (override) return override;
  return publicAppUrl('/api/integrations/linkedin/callback');
}

export interface LinkedInOAuthStatePayload {
  /** Event slug for post-connect redirect (optional). */
  eventSlug?: string;
  /** Clerk user id that initiated connect. */
  clerkUserId?: string;
  /** Unix ms issued-at. */
  iat: number;
  /** CSRF nonce. */
  n: string;
}

export function signLinkedInOAuthState(
  payload: Omit<LinkedInOAuthStatePayload, 'iat' | 'n'> & {
    n?: string;
  },
  env: LinkedInEnv = process.env
): string {
  const full: LinkedInOAuthStatePayload = {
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

export function verifyLinkedInOAuthState(
  state: string,
  env: LinkedInEnv = process.env
): LinkedInOAuthStatePayload | null {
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
    ) as LinkedInOAuthStatePayload;
    if (!parsed.iat || Date.now() - parsed.iat > STATE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildLinkedInAuthorizeUrl(input: {
  state: string;
  env?: LinkedInEnv;
  scopes?: string;
}): string | null {
  const env = input.env ?? process.env;
  const clientId = getLinkedInClientId(env);
  if (!clientId) return null;

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: linkedInOAuthRedirectUri(env),
    state: input.state,
    scope: input.scopes ?? LINKEDIN_MARKETING_SCOPES,
  });
  return `${LINKEDIN_OAUTH_AUTHORIZE_URL}?${params.toString()}`;
}
