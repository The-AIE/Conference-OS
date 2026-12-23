/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Export the promotions foundation so channel adapters and promotion skills share UTM, copy,
 * package, and attribution rules instead of reimplementing them.
 * Export pure helpers only: import server DB helpers from ./attribution-server directly,
 * never through this client-reachable barrel.
 */

export * from './types';
export * from './prohibited-words';
export * from './voice-profile';
export * from './utm';
export * from './copy';
export * from './creative';
export * from './package';
export * from './skills';
export * from './attribution';
// Export the shared channel interface and the Meta, LinkedIn, and Google Ads adapters.
export {
  assertLandingUrlsKeepUtms,
  type AdChannelAdapter,
  type AdChannelId,
  type AdChannelConnectionState,
  type CreateChannelCampaignInput,
  type CreateChannelCampaignResult,
} from './channels/types';
