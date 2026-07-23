/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Promotions module foundation (#436) — AI ad-asset generation with UTM
 * discipline. Channel adapters (#437 Meta first) and the skills library
 * (#438) should import from here rather than re-implementing UTM/copy rules.
 */

export * from './types';
export * from './prohibited-words';
export * from './voice-profile';
export * from './utm';
export * from './copy';
export * from './creative';
export * from './package';
// Channel adapter interface + LinkedIn (#440). Meta/Google import the same shape.
export {
  assertLandingUrlsKeepUtms,
  type AdChannelAdapter,
  type AdChannelId,
  type AdChannelConnectionState,
  type CreateChannelCampaignInput,
  type CreateChannelCampaignResult,
} from './channels/types';
