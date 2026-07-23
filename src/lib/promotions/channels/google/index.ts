/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
