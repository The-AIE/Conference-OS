/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Paid channel adapters for the promotions module.
 * Meta (#438), LinkedIn (#440), and Google Ads (#439) all implement
 * AdChannelAdapter against the same interface.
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
export {
  createMetaAdapter,
  metaAdsAdapter,
  getMetaAppConfig,
  isMetaAdsConfigured,
  getMetaConnectionState,
  buildMetaAuthorizeUrl,
  signMetaOAuthState,
  verifyMetaOAuthState,
  metaOAuthRedirectUri,
  disconnectMetaConnection,
  upsertMetaConnection,
  updateMetaConnectionAccount,
  resolveMetaAccessToken,
  listMetaAdAccounts,
  listMetaPages,
  exchangeMetaAuthorizationCode,
  buildMetaLinkAdCreativePayload,
  getMetaAdAccountId,
  getMetaAppId,
  getMetaPageId,
  normalizeMetaAdAccountId,
} from './meta';
export {
  createGoogleAdsAdapter,
  googleAdsAdapter,
  getGoogleAdsAppConfig,
  isGoogleAdsConfigured,
  getGoogleAdsConnectionState,
  buildGoogleAdsAuthorizeUrl,
  signGoogleAdsOAuthState,
  verifyGoogleAdsOAuthState,
  googleAdsOAuthRedirectUri,
  disconnectGoogleAdsConnection,
  upsertGoogleAdsConnection,
  updateGoogleAdsConnectionCustomer,
  resolveGoogleAdsAccessToken,
  listAccessibleCustomers,
  pickCustomerIdFromResourceNames,
  exchangeGoogleAdsAuthorizationCode,
  buildResponsiveSearchAdOperation,
  mapToGoogleStatus,
  getGoogleAdsCustomerId,
  getGoogleAdsClientId,
  getGoogleAdsDeveloperToken,
} from './google';
