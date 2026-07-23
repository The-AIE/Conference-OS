/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Meta Ads insights spend provider (#441).
 *
 * Live Marketing API insights pull lands with the Meta channel adapter
 * (#438). Until credentials + insights are wired, this degrades gracefully
 * so the attribution loop still surfaces UTM-attributed registrations.
 */

import type {
  SpendFetchInput,
  SpendFetchResult,
  SpendProvider,
} from './types';

function metaConfigured(): boolean {
  const token =
    process.env.META_ADS_ACCESS_TOKEN?.trim() ||
    process.env.META_ACCESS_TOKEN?.trim() ||
    process.env.FACEBOOK_ACCESS_TOKEN?.trim();
  const account =
    process.env.META_AD_ACCOUNT_ID?.trim() ||
    process.env.FACEBOOK_AD_ACCOUNT_ID?.trim();
  return Boolean(token && account);
}

export const metaSpendProvider: SpendProvider = {
  id: 'meta',
  channel: 'meta',
  isConfigured() {
    return metaConfigured();
  },
  async fetchPerformance(_input: SpendFetchInput): Promise<SpendFetchResult> {
    if (!metaConfigured()) {
      return {
        provider: 'meta',
        channel: 'meta',
        degraded: true,
        reason:
          'Meta Ads insights not configured (META_ADS_ACCESS_TOKEN + META_AD_ACCOUNT_ID).',
        snapshots: [],
      };
    }
    // Live insights fetch is intentionally deferred to the Meta channel work
    // (#438). Returning degraded-empty keeps CPR UI honest without inventing spend.
    return {
      provider: 'meta',
      channel: 'meta',
      degraded: true,
      reason:
        'Meta insights pull is not yet implemented; UTM-attributed registrations still appear.',
      snapshots: [],
    };
  },
};
