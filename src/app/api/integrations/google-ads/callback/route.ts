/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  exchangeGoogleAdsAuthorizationCode,
  getGoogleAdsCustomerId,
  getGoogleAdsDeveloperToken,
  googleAdsOAuthRedirectUri,
  listAccessibleCustomers,
  pickCustomerIdFromResourceNames,
  upsertGoogleAdsConnection,
  verifyGoogleAdsOAuthState,
} from '@/lib/promotions/channels';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponseFromUnknown } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

function redirectWith(
  request: NextRequest,
  eventSlug: string | undefined,
  query: string
): NextResponse {
  const path = eventSlug
    ? `/organizer/events/${encodeURIComponent(eventSlug)}/promotions`
    : '/organizer';
  const url = new URL(path, request.url);
  url.searchParams.set('google_ads', query);
  return NextResponse.redirect(url);
}

/**
 * GET /api/integrations/google-ads/callback
 * OAuth redirect handler for Google Ads API.
 */
export async function GET(request: NextRequest) {
  try {
    const query = parseQuery(callbackQuerySchema, request);
    if (query instanceof Response) return query;

    const code = query.code;
    const state = query.state;
    const oauthError = query.error;
    const errorDescription = query.error_description || oauthError;

    const statePayload = state ? verifyGoogleAdsOAuthState(state) : null;
    const eventSlug = statePayload?.eventSlug;

    if (oauthError) {
      return redirectWith(
        request,
        eventSlug,
        `error&google_ads_message=${encodeURIComponent(errorDescription || 'denied')}`
      );
    }

    if (!code || !statePayload) {
      return redirectWith(request, eventSlug, 'error_invalid_state');
    }

    try {
      const redirectUri = googleAdsOAuthRedirectUri();
      const tokens = await exchangeGoogleAdsAuthorizationCode({
        code,
        redirectUri,
      });

      let customerId = getGoogleAdsCustomerId() || null;

      // Prefer a single accessible customer when env does not pin one.
      if (!customerId) {
        const developerToken = getGoogleAdsDeveloperToken();
        if (developerToken) {
          try {
            const names = await listAccessibleCustomers(
              tokens.access_token,
              developerToken
            );
            customerId = pickCustomerIdFromResourceNames(names);
          } catch {
            // Non-fatal — organizer can set GOOGLE_ADS_CUSTOMER_ID later.
          }
        }
      }

      await upsertGoogleAdsConnection({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? null,
        expiresInSeconds: tokens.expires_in,
        scopes: tokens.scope ?? null,
        customerId,
        connectedByClerkId: statePayload.clerkUserId ?? null,
        status: 'CONNECTED',
        lastError: null,
      });

      return redirectWith(
        request,
        eventSlug,
        customerId ? 'connected' : 'connected_no_account'
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Google Ads OAuth failed';
      return redirectWith(
        request,
        eventSlug,
        `error&google_ads_message=${encodeURIComponent(message.slice(0, 200))}`
      );
    }
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
