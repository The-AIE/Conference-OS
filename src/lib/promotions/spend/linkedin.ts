/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * LinkedIn Ads analytics spend provider (#441).
 *
 * Connection + campaign CRUD live under promotions/channels/linkedin (#440).
 * Analytics (spend/clicks/impressions) are a separate insights surface; this
 * provider degrades when OAuth is missing or analytics are not wired yet.
 */

import type {
  SpendFetchInput,
  SpendFetchResult,
  SpendProvider,
} from './types';

function linkedInConfigured(): boolean {
  const token = process.env.LINKEDIN_ACCESS_TOKEN?.trim();
  const clientId = process.env.LINKEDIN_CLIENT_ID?.trim();
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim();
  // Token-only (dev) or OAuth client pair is enough to *attempt* analytics later.
  return Boolean(token || (clientId && clientSecret));
}

export const linkedInSpendProvider: SpendProvider = {
  id: 'linkedin',
  channel: 'linkedin',
  isConfigured() {
    return linkedInConfigured();
  },
  async fetchPerformance(_input: SpendFetchInput): Promise<SpendFetchResult> {
    if (!linkedInConfigured()) {
      return {
        provider: 'linkedin',
        channel: 'linkedin',
        degraded: true,
        reason:
          'LinkedIn Ads not configured (LINKEDIN_CLIENT_ID/SECRET or LINKEDIN_ACCESS_TOKEN).',
        snapshots: [],
      };
    }
    return {
      provider: 'linkedin',
      channel: 'linkedin',
      degraded: true,
      reason:
        'LinkedIn analytics pull is not yet implemented; UTM-attributed registrations still appear.',
      snapshots: [],
    };
  },
};
