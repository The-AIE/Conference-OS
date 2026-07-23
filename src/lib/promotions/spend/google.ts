/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Google Ads spend provider stub (#441 / #439).
 *
 * Extends cleanly when the Google Ads channel adapter lands — same contract
 * as Meta/LinkedIn providers.
 */

import type {
  SpendFetchInput,
  SpendFetchResult,
  SpendProvider,
} from './types';

function googleConfigured(): boolean {
  const developerToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
  const clientId = process.env.GOOGLE_ADS_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_ADS_CLIENT_SECRET?.trim();
  const refresh = process.env.GOOGLE_ADS_REFRESH_TOKEN?.trim();
  const customer = process.env.GOOGLE_ADS_CUSTOMER_ID?.trim();
  return Boolean(developerToken && clientId && clientSecret && refresh && customer);
}

export const googleSpendProvider: SpendProvider = {
  id: 'google',
  channel: 'google',
  isConfigured() {
    return googleConfigured();
  },
  async fetchPerformance(_input: SpendFetchInput): Promise<SpendFetchResult> {
    if (!googleConfigured()) {
      return {
        provider: 'google',
        channel: 'google',
        degraded: true,
        reason:
          'Google Ads not configured (GOOGLE_ADS_* developer token, OAuth, customer id).',
        snapshots: [],
      };
    }
    return {
      provider: 'google',
      channel: 'google',
      degraded: true,
      reason:
        'Google Ads insights pull is not yet implemented; UTM-attributed registrations still appear.',
      snapshots: [],
    };
  },
};
