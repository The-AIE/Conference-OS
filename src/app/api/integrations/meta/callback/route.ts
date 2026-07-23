/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  exchangeMetaAuthorizationCode,
  listMetaAdAccounts,
  listMetaPages,
  metaOAuthRedirectUri,
  upsertMetaConnection,
  verifyMetaOAuthState,
} from '@/lib/promotions/channels';
import {
  getMetaAdAccountId,
  getMetaPageId,
} from '@/lib/promotions/channels/meta/config';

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
  // query may include extra params like meta_message=...
  const [status, ...rest] = query.split('&');
  url.searchParams.set('meta', status);
  for (const part of rest) {
    const [k, v] = part.split('=');
    if (k && v) url.searchParams.set(k, decodeURIComponent(v));
  }
  return NextResponse.redirect(url);
}

/**
 * GET /api/integrations/meta/callback
 * OAuth redirect handler for Meta Marketing API.
 */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const state = request.nextUrl.searchParams.get('state');
  const oauthError = request.nextUrl.searchParams.get('error');
  const errorDescription =
    request.nextUrl.searchParams.get('error_description') ||
    request.nextUrl.searchParams.get('error_message') ||
    oauthError;

  const statePayload = state ? verifyMetaOAuthState(state) : null;
  const eventSlug = statePayload?.eventSlug;

  if (oauthError) {
    return redirectWith(
      request,
      eventSlug,
      `error&meta_message=${encodeURIComponent(errorDescription || 'denied')}`
    );
  }

  if (!code || !statePayload) {
    return redirectWith(request, eventSlug, 'error_invalid_state');
  }

  try {
    const redirectUri = metaOAuthRedirectUri();
    const tokens = await exchangeMetaAuthorizationCode({
      code,
      redirectUri,
    });

    let adAccountId = getMetaAdAccountId() || null;
    let pageId = getMetaPageId() || null;

    // Prefer a single visible ad account when env does not pin one.
    if (!adAccountId) {
      try {
        const accounts = await listMetaAdAccounts(tokens.access_token);
        if (accounts.length === 1) {
          adAccountId = accounts[0].id;
        }
      } catch {
        // Non-fatal — organizer can set META_ADS_AD_ACCOUNT_ID later.
      }
    }

    if (!pageId) {
      try {
        const pages = await listMetaPages(tokens.access_token);
        if (pages.length === 1) {
          pageId = pages[0].id;
        }
      } catch {
        // Non-fatal — creatives require META_ADS_PAGE_ID.
      }
    }

    await upsertMetaConnection({
      accessToken: tokens.access_token,
      expiresInSeconds: tokens.expires_in ?? null,
      scopes: null,
      adAccountId,
      pageId,
      connectedByClerkId: statePayload.clerkUserId ?? null,
      status: 'CONNECTED',
      lastError: null,
    });

    let flash = 'connected';
    if (!adAccountId) flash = 'connected_no_account';
    else if (!pageId) flash = 'connected_no_page';

    return redirectWith(request, eventSlug, flash);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Meta OAuth failed';
    return redirectWith(
      request,
      eventSlug,
      `error&meta_message=${encodeURIComponent(message.slice(0, 200))}`
    );
  }
}
