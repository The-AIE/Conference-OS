/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export {
  getGoogleAdsAppConfig,
  isGoogleAdsConfigured,
  getGoogleAdsCustomerId,
  getGoogleAdsClientId,
  getGoogleAdsClientSecret,
  getGoogleAdsDeveloperToken,
  getGoogleAdsEnvAccessToken,
  getGoogleAdsEnvRefreshToken,
  getGoogleAdsLoginCustomerId,
  GOOGLE_ADS_API_BASE,
  GOOGLE_ADS_API_VERSION,
  GOOGLE_ADS_SCOPES,
  GOOGLE_OAUTH_AUTHORIZE_URL,
  GOOGLE_OAUTH_TOKEN_URL,
  customerResourceName,
  dollarsToMicros,
} from './config';
export {
  GoogleAdsApiError,
  exchangeGoogleAdsAuthorizationCode,
  refreshGoogleAdsAccessToken,
  googleAdsRequest,
  listAccessibleCustomers,
  pickCustomerIdFromResourceNames,
  resourceIdFromName,
  resolveDeveloperToken,
} from './client';
export {
  buildGoogleAdsAuthorizeUrl,
  signGoogleAdsOAuthState,
  verifyGoogleAdsOAuthState,
  googleAdsOAuthRedirectUri,
} from './oauth';
export {
  buildResponsiveSearchAdOperation,
  createGoogleAdsAdapter,
  googleAdsAdapter,
  mapToGoogleStatus,
} from './adapter';
export {
  disconnectGoogleAdsConnection,
  getGoogleAdsConnection,
  getGoogleAdsConnectionState,
  resolveGoogleAdsAccessToken,
  updateGoogleAdsConnectionCustomer,
  upsertGoogleAdsConnection,
} from './connection';
