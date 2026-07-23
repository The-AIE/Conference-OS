/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  exchangeLinkedInAuthorizationCode,
  linkedInOAuthRedirectUri,
  listAdAccounts,
  upsertLinkedInConnection,
  verifyLinkedInOAuthState,
} from '@/lib/promotions/channels';
import { getLinkedInAdAccountId } from '@/lib/promotions/channels/linkedin/config';

export const dynamic = 'force-dynamic';

function redirectWith(
  request: NextRequest,
  eventSlug: string | undefined,
  query: string
): NextResponse {
  const path = eventSlug
    ? `/organizer/events/${encodeURIComponent(eventSlug)}/promotions`
    : '/organizer';
  const url = new URL(path, request.url);
  url.searchParams.set('linkedin', query);
  return NextResponse.redirect(url);
}

/**
 * GET /api/integrations/linkedin/callback
 * OAuth redirect handler for LinkedIn Marketing API.
 */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const state = request.nextUrl.searchParams.get('state');
  const oauthError = request.nextUrl.searchParams.get('error');
  const errorDescription =
    request.nextUrl.searchParams.get('error_description') || oauthError;

  const statePayload = state ? verifyLinkedInOAuthState(state) : null;
  const eventSlug = statePayload?.eventSlug;

  if (oauthError) {
    return redirectWith(
      request,
      eventSlug,
      `error&linkedin_message=${encodeURIComponent(errorDescription || 'denied')}`
    );
  }

  if (!code || !statePayload) {
    return redirectWith(request, eventSlug, 'error_invalid_state');
  }

  try {
    const redirectUri = linkedInOAuthRedirectUri();
    const tokens = await exchangeLinkedInAuthorizationCode({
      code,
      redirectUri,
    });

    let adAccountId = getLinkedInAdAccountId() || null;

    // Prefer a single visible ACTIVE account when env does not pin one.
    if (!adAccountId) {
      try {
        const accounts = await listAdAccounts(tokens.access_token);
        if (accounts.length === 1) {
          adAccountId = accounts[0].id;
        }
      } catch {
        // Non-fatal — organizer can set LINKEDIN_AD_ACCOUNT_ID later.
      }
    }

    await upsertLinkedInConnection({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? null,
      expiresInSeconds: tokens.expires_in,
      scopes: tokens.scope ?? null,
      adAccountId,
      connectedByClerkId: statePayload.clerkUserId ?? null,
      status: 'CONNECTED',
      lastError: null,
    });

    return redirectWith(
      request,
      eventSlug,
      adAccountId ? 'connected' : 'connected_no_account'
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'LinkedIn OAuth failed';
    return redirectWith(
      request,
      eventSlug,
      `error&linkedin_message=${encodeURIComponent(message.slice(0, 200))}`
    );
  }
}
