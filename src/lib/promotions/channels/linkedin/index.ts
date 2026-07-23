/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export {
  getLinkedInAppConfig,
  isLinkedInMarketingConfigured,
  getLinkedInAdAccountId,
  getLinkedInClientId,
  getLinkedInClientSecret,
  getLinkedInEnvAccessToken,
  getLinkedInOrganizationUrn,
  LINKEDIN_API_BASE,
  LINKEDIN_MARKETING_VERSION,
  LINKEDIN_OAUTH_AUTHORIZE_URL,
  LINKEDIN_OAUTH_TOKEN_URL,
  LINKEDIN_MARKETING_SCOPES,
  sponsoredAccountUrn,
  sponsoredCampaignGroupUrn,
  sponsoredCampaignUrn,
} from './config';
export {
  LinkedInApiError,
  exchangeLinkedInAuthorizationCode,
  refreshLinkedInAccessToken,
  linkedInRequest,
  listAdAccounts,
} from './client';
export {
  buildLinkedInAuthorizeUrl,
  signLinkedInOAuthState,
  verifyLinkedInOAuthState,
  linkedInOAuthRedirectUri,
} from './oauth';
export {
  buildTextAdCreativePayload,
  buildSponsoredUpdateCreativeVariables,
  createLinkedInAdapter,
  linkedInAdsAdapter,
} from './adapter';
export {
  disconnectLinkedInConnection,
  getLinkedInConnection,
  getLinkedInConnectionState,
  resolveLinkedInAccessToken,
  updateLinkedInConnectionAccount,
  upsertLinkedInConnection,
} from './connection';
