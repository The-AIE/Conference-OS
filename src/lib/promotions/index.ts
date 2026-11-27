/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Promotions module foundation  — AI ad-asset generation with UTM
 * discipline. Channel adapters ( Meta,  Google,  LinkedIn) and
 * the skills library  should import from here rather than re-implementing
 * UTM/copy rules. Paid-promo attribution  is also exported from here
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
// Channel adapter interface + Meta  / LinkedIn  / Google Ads.
export {
  assertLandingUrlsKeepUtms,
  type AdChannelAdapter,
  type AdChannelId,
  type AdChannelConnectionState,
  type CreateChannelCampaignInput,
  type CreateChannelCampaignResult,
} from './channels/types';
