/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Env-gated Meta Marketing API configuration (#438).
 *
 * Required for OAuth app: META_APP_ID + META_APP_SECRET.
 * Optional service-token shortcut (no interactive OAuth): META_ADS_ACCESS_TOKEN.
 * Ad account: META_ADS_AD_ACCOUNT_ID (act_… or bare digits).
 * Page for link ads: META_ADS_PAGE_ID (or selected after OAuth).
 */

export const META_GRAPH_API_VERSION = 'v21.0';
export const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_API_VERSION}`;
export const META_OAUTH_AUTHORIZE_URL = `https://www.facebook.com/${META_GRAPH_API_VERSION}/dialog/oauth`;
export const META_OAUTH_TOKEN_URL = `${META_GRAPH_BASE}/oauth/access_token`;

/**
 * Marketing + page scopes for campaign create/manage and link-ad creatives.
 * Organizers may need Business Manager / ad-account roles granted to the app.
 */
export const META_ADS_SCOPES = [
  'ads_management',
  'ads_read',
  'business_management',
  'pages_show_list',
  'pages_read_engagement',
].join(',');

const PLACEHOLDER_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;

export type MetaEnv = Readonly<Record<string, string | undefined>>;

export function hasUsableEnvValue(env: MetaEnv, name: string): boolean {
  const value = env[name]?.trim();
  return Boolean(value && !PLACEHOLDER_PATTERN.test(value));
}

export function getMetaAppId(env: MetaEnv = process.env): string | null {
  // Accept FACEBOOK_APP_ID as an alias used by some Meta SDK samples.
  const v = env.META_APP_ID?.trim() || env.FACEBOOK_APP_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

export function getMetaAppSecret(env: MetaEnv = process.env): string | null {
  const v = env.META_APP_SECRET?.trim() || env.FACEBOOK_APP_SECRET?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

/** Optional long-lived / system-user token (bypasses interactive OAuth). */
export function getMetaEnvAccessToken(env: MetaEnv = process.env): string | null {
  const v = env.META_ADS_ACCESS_TOKEN?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

/**
 * Normalize ad account id to Meta's `act_…` form.
 * Accepts `act_123` or bare `123`.
 */
export function normalizeMetaAdAccountId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith('act_')) return trimmed;
  return `act_${trimmed}`;
}

export function getMetaAdAccountId(env: MetaEnv = process.env): string | null {
  const v = env.META_ADS_AD_ACCOUNT_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return normalizeMetaAdAccountId(v);
}

export function getMetaPageId(env: MetaEnv = process.env): string | null {
  const v = env.META_ADS_PAGE_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

export interface MetaAppConfigState {
  configured: boolean;
  missingEnv: string[];
  appId: string | null;
  hasAppSecret: boolean;
  envAccessToken: boolean;
  adAccountId: string | null;
  pageId: string | null;
}

/**
 * Env-gate for the Meta Ads channel.
 * "Configured" means the OAuth app credentials are present OR a service token
 * + ad account is available for headless use.
 */
export function getMetaAppConfig(env: MetaEnv = process.env): MetaAppConfigState {
  const appId = getMetaAppId(env);
  const appSecret = getMetaAppSecret(env);
  const envAccessToken = Boolean(getMetaEnvAccessToken(env));
  const adAccountId = getMetaAdAccountId(env);
  const pageId = getMetaPageId(env);

  const missingEnv: string[] = [];
  const oauthAppReady = Boolean(appId && appSecret);
  const serviceTokenReady = envAccessToken && Boolean(adAccountId);

  if (!oauthAppReady && !serviceTokenReady) {
    if (!appId) missingEnv.push('META_APP_ID');
    if (!appSecret) missingEnv.push('META_APP_SECRET');
    if (!envAccessToken) {
      missingEnv.push('META_ADS_ACCESS_TOKEN (optional without OAuth app)');
    }
    if (!adAccountId && envAccessToken) {
      missingEnv.push('META_ADS_AD_ACCOUNT_ID');
    }
  }

  return {
    configured: oauthAppReady || serviceTokenReady,
    missingEnv,
    appId,
    hasAppSecret: Boolean(appSecret),
    envAccessToken,
    adAccountId,
    pageId,
  };
}

export function isMetaAdsConfigured(env: MetaEnv = process.env): boolean {
  return getMetaAppConfig(env).configured;
}

/** Convert a decimal budget string (e.g. "25.00") to minor units (cents). */
export function dailyBudgetToMinorUnits(
  amount: string | undefined,
  fallback = 2500
): number {
  if (!amount?.trim()) return fallback;
  const n = Number.parseFloat(amount.trim());
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(1, Math.round(n * 100));
}
