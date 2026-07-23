/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Promotions module foundation (#436) — AI ad-asset generation with UTM
 * discipline. Channel adapters (#438 Meta, #439 Google, #440 LinkedIn) and
 * the skills library (#437) should import from here rather than re-implementing
 * UTM/copy rules. Paid-promo attribution (#441) is also exported from here
 * (pure helpers only — server DB helpers import attribution-server directly).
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
// Channel adapter interface + Meta (#438) / LinkedIn (#440) / Google Ads (#439).
export {
  assertLandingUrlsKeepUtms,
  type AdChannelAdapter,
  type AdChannelId,
  type AdChannelConnectionState,
  type CreateChannelCampaignInput,
  type CreateChannelCampaignResult,
} from './channels/types';
