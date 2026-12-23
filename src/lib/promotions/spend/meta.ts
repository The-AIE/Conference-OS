/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Return degraded empty Meta performance until credentials and live insights are available, while
 * preserving UTM-attributed registration reporting.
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
    // Do not invent spend while live Meta insights are unavailable; return degraded empty performance
    // so cost reporting remains explicit.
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
