/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export {
  getMetaAppConfig,
  isMetaAdsConfigured,
  getMetaAdAccountId,
  getMetaAppId,
  getMetaAppSecret,
  getMetaEnvAccessToken,
  getMetaPageId,
  normalizeMetaAdAccountId,
  dailyBudgetToMinorUnits,
  META_GRAPH_API_VERSION,
  META_GRAPH_BASE,
  META_OAUTH_AUTHORIZE_URL,
  META_OAUTH_TOKEN_URL,
  META_ADS_SCOPES,
} from './config';
export {
  MetaApiError,
  exchangeMetaAuthorizationCode,
  exchangeMetaLongLivedToken,
  metaRequest,
  listMetaAdAccounts,
  listMetaPages,
} from './client';
export {
  buildMetaAuthorizeUrl,
  signMetaOAuthState,
  verifyMetaOAuthState,
  metaOAuthRedirectUri,
} from './oauth';
export {
  buildMetaLinkAdCreativePayload,
  createMetaAdapter,
  metaAdsAdapter,
} from './adapter';
export {
  disconnectMetaConnection,
  getMetaConnection,
  getMetaConnectionState,
  resolveMetaAccessToken,
  updateMetaConnectionAccount,
  upsertMetaConnection,
  toMetaCredentialError,
} from './connection';
