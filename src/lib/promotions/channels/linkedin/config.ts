/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Env-gated LinkedIn Marketing API configuration (#440).
 *
 * Required for OAuth app: LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET.
 * Optional service-token shortcut (no interactive OAuth): LINKEDIN_ACCESS_TOKEN.
 * Ad account: LINKEDIN_AD_ACCOUNT_ID (numeric) or selected at connect time.
 */

export const LINKEDIN_OAUTH_AUTHORIZE_URL =
  'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_OAUTH_TOKEN_URL =
  'https://www.linkedin.com/oauth/v2/accessToken';
export const LINKEDIN_API_BASE = 'https://api.linkedin.com/rest';

/** Marketing API version header (YYYYMM). Bump deliberately. */
export const LINKEDIN_MARKETING_VERSION = '202605';

/**
 * Scopes for Campaign Manager create/manage.
 * - r_ads / rw_ads: ad accounts, campaigns, creatives
 * - r_organization_social / w_organization_social: optional sponsored content
 */
export const LINKEDIN_MARKETING_SCOPES = [
  'r_ads',
  'rw_ads',
  'r_ads_reporting',
  'openid',
  'profile',
].join(' ');

const PLACEHOLDER_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;

export type LinkedInEnv = Readonly<Record<string, string | undefined>>;

export function hasUsableEnvValue(
  env: LinkedInEnv,
  name: string
): boolean {
  const value = env[name]?.trim();
  return Boolean(value && !PLACEHOLDER_PATTERN.test(value));
}

export function getLinkedInClientId(env: LinkedInEnv = process.env): string | null {
  const v = env.LINKEDIN_CLIENT_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

export function getLinkedInClientSecret(
  env: LinkedInEnv = process.env
): string | null {
  const v = env.LINKEDIN_CLIENT_SECRET?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

/** Optional long-lived / manually provisioned token (bypasses interactive OAuth). */
export function getLinkedInEnvAccessToken(
  env: LinkedInEnv = process.env
): string | null {
  const v = env.LINKEDIN_ACCESS_TOKEN?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

export function getLinkedInAdAccountId(
  env: LinkedInEnv = process.env
): string | null {
  const v = env.LINKEDIN_AD_ACCOUNT_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  // Normalize urn form to bare numeric id.
  const m = v.match(/(\d+)\s*$/);
  return m ? m[1] : v;
}

export function getLinkedInOrganizationUrn(
  env: LinkedInEnv = process.env
): string | null {
  const v = env.LINKEDIN_ORGANIZATION_URN?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  if (v.startsWith('urn:li:')) return v;
  if (/^\d+$/.test(v)) return `urn:li:organization:${v}`;
  return v;
}

export interface LinkedInAppConfigState {
  configured: boolean;
  missingEnv: string[];
  clientId: string | null;
  hasClientSecret: boolean;
  envAccessToken: boolean;
  adAccountId: string | null;
}

/**
 * Env-gate for the LinkedIn Marketing channel.
 * "Configured" means the OAuth app credentials are present OR a service token
 * + ad account is available for headless use.
 */
export function getLinkedInAppConfig(
  env: LinkedInEnv = process.env
): LinkedInAppConfigState {
  const clientId = getLinkedInClientId(env);
  const clientSecret = getLinkedInClientSecret(env);
  const envAccessToken = Boolean(getLinkedInEnvAccessToken(env));
  const adAccountId = getLinkedInAdAccountId(env);

  const missingEnv: string[] = [];
  const oauthAppReady = Boolean(clientId && clientSecret);
  const serviceTokenReady = envAccessToken && Boolean(adAccountId);

  if (!oauthAppReady && !serviceTokenReady) {
    if (!clientId) missingEnv.push('LINKEDIN_CLIENT_ID');
    if (!clientSecret) missingEnv.push('LINKEDIN_CLIENT_SECRET');
    // Surface the service-token path as an alternative when app is incomplete.
    if (!envAccessToken) {
      missingEnv.push('LINKEDIN_ACCESS_TOKEN (optional without OAuth app)');
    }
    if (!adAccountId && envAccessToken) {
      missingEnv.push('LINKEDIN_AD_ACCOUNT_ID');
    }
  }

  return {
    configured: oauthAppReady || serviceTokenReady,
    missingEnv,
    clientId,
    hasClientSecret: Boolean(clientSecret),
    envAccessToken,
    adAccountId,
  };
}

export function isLinkedInMarketingConfigured(
  env: LinkedInEnv = process.env
): boolean {
  return getLinkedInAppConfig(env).configured;
}

export function sponsoredAccountUrn(adAccountId: string): string {
  const id = adAccountId.replace(/^urn:li:sponsoredAccount:/, '');
  return `urn:li:sponsoredAccount:${id}`;
}

export function sponsoredCampaignGroupUrn(id: string): string {
  const bare = id.replace(/^urn:li:sponsoredCampaignGroup:/, '');
  return `urn:li:sponsoredCampaignGroup:${bare}`;
}

export function sponsoredCampaignUrn(id: string): string {
  const bare = id.replace(/^urn:li:sponsoredCampaign:/, '');
  return `urn:li:sponsoredCampaign:${bare}`;
}
