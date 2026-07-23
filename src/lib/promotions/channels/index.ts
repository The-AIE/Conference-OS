/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Paid channel adapters for the promotions module.
 * LinkedIn (#440) ships first full API adapter; Meta/Google plug in later
 * against the same AdChannelAdapter interface.
 */

export * from './types';
export {
  createLinkedInAdapter,
  linkedInAdsAdapter,
  getLinkedInAppConfig,
  isLinkedInMarketingConfigured,
  getLinkedInConnectionState,
  buildLinkedInAuthorizeUrl,
  signLinkedInOAuthState,
  verifyLinkedInOAuthState,
  linkedInOAuthRedirectUri,
  disconnectLinkedInConnection,
  upsertLinkedInConnection,
  updateLinkedInConnectionAccount,
  resolveLinkedInAccessToken,
  listAdAccounts,
  exchangeLinkedInAuthorizationCode,
  buildTextAdCreativePayload,
  buildSponsoredUpdateCreativeVariables,
  getLinkedInAdAccountId,
  getLinkedInClientId,
} from './linkedin';
