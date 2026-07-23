/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Stub spend provider (#441).
 *
 * Returns empty performance so the attribution UI/report always work when
 * live Meta/Google/LinkedIn insights APIs are not wired. Callers may also
 * use `buildManualSpendSnapshots` for organizer-entered numbers later.
 */

import type { SpendSnapshot } from '../attribution';
import type {
  SpendFetchInput,
  SpendFetchResult,
  SpendProvider,
} from './types';

export const stubSpendProvider: SpendProvider = {
  id: 'stub',
  channel: 'generic',
  isConfigured() {
    return true;
  },
  async fetchPerformance(_input: SpendFetchInput): Promise<SpendFetchResult> {
    return {
      provider: 'stub',
      channel: 'generic',
      degraded: true,
      reason:
        'No live spend provider connected. Attributed registrations still show; CPR appears once Meta/Google/LinkedIn insights or manual spend is available.',
      snapshots: [],
    };
  },
};

/** Helper for tests and future manual-entry UI. */
export function buildManualSpendSnapshots(
  rows: Array<{
    channel: string;
    utmSource: string;
    utmMedium?: string;
    utmCampaign: string;
    spendCents: number;
    impressions?: number;
    clicks?: number;
    externalCampaignId?: string;
  }>,
): SpendSnapshot[] {
  return rows.map((row) => ({
    channel: row.channel,
    utmSource: row.utmSource,
    utmMedium: row.utmMedium ?? 'paid',
    utmCampaign: row.utmCampaign,
    externalCampaignId: row.externalCampaignId,
    spendCents: row.spendCents,
    impressions: row.impressions ?? 0,
    clicks: row.clicks ?? 0,
    currency: 'USD',
  }));
}
