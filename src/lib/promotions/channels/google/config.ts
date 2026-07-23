/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Env-gated Google Ads API configuration (#439).
 *
 * Required for OAuth app: GOOGLE_ADS_CLIENT_ID + GOOGLE_ADS_CLIENT_SECRET
 *   + GOOGLE_ADS_DEVELOPER_TOKEN.
 * Optional service-token shortcut: GOOGLE_ADS_REFRESH_TOKEN (or ACCESS_TOKEN)
 *   + GOOGLE_ADS_CUSTOMER_ID.
 */

export const GOOGLE_OAUTH_AUTHORIZE_URL =
  'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Google Ads API REST base (no trailing slash). Bump version deliberately. */
export const GOOGLE_ADS_API_VERSION = 'v19';
export const GOOGLE_ADS_API_BASE = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;

/** OAuth scope for Google Ads API create/manage. */
export const GOOGLE_ADS_SCOPES = 'https://www.googleapis.com/auth/adwords';

const PLACEHOLDER_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;

export type GoogleAdsEnv = Readonly<Record<string, string | undefined>>;

export function hasUsableEnvValue(
  env: GoogleAdsEnv,
  name: string
): boolean {
  const value = env[name]?.trim();
  return Boolean(value && !PLACEHOLDER_PATTERN.test(value));
}

export function getGoogleAdsClientId(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_CLIENT_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

export function getGoogleAdsClientSecret(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_CLIENT_SECRET?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

export function getGoogleAdsDeveloperToken(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

/** Optional long-lived access token (bypasses interactive OAuth). */
export function getGoogleAdsEnvAccessToken(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_ACCESS_TOKEN?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

/** Optional refresh token for headless / service use without interactive OAuth. */
export function getGoogleAdsEnvRefreshToken(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_REFRESH_TOKEN?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  return v;
}

/** Digits-only customer id (strips hyphens). */
export function getGoogleAdsCustomerId(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_CUSTOMER_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  const digits = v.replace(/-/g, '');
  if (!/^\d+$/.test(digits)) return null;
  return digits;
}

export function getGoogleAdsLoginCustomerId(
  env: GoogleAdsEnv = process.env
): string | null {
  const v = env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.trim();
  if (!v || PLACEHOLDER_PATTERN.test(v)) return null;
  const digits = v.replace(/-/g, '');
  if (!/^\d+$/.test(digits)) return null;
  return digits;
}

export interface GoogleAdsAppConfigState {
  configured: boolean;
  missingEnv: string[];
  clientId: string | null;
  hasClientSecret: boolean;
  hasDeveloperToken: boolean;
  envAccessToken: boolean;
  envRefreshToken: boolean;
  customerId: string | null;
}

/**
 * Env-gate for the Google Ads channel.
 * "Configured" means OAuth app + developer token are present, OR a service
 * token path (refresh/access + customer + developer token) is available.
 */
export function getGoogleAdsAppConfig(
  env: GoogleAdsEnv = process.env
): GoogleAdsAppConfigState {
  const clientId = getGoogleAdsClientId(env);
  const clientSecret = getGoogleAdsClientSecret(env);
  const developerToken = getGoogleAdsDeveloperToken(env);
  const envAccessToken = Boolean(getGoogleAdsEnvAccessToken(env));
  const envRefreshToken = Boolean(getGoogleAdsEnvRefreshToken(env));
  const customerId = getGoogleAdsCustomerId(env);

  const missingEnv: string[] = [];
  const oauthAppReady = Boolean(clientId && clientSecret && developerToken);
  const serviceTokenReady =
    Boolean(developerToken) &&
    Boolean(customerId) &&
    (envAccessToken || envRefreshToken);

  if (!oauthAppReady && !serviceTokenReady) {
    if (!clientId) missingEnv.push('GOOGLE_ADS_CLIENT_ID');
    if (!clientSecret) missingEnv.push('GOOGLE_ADS_CLIENT_SECRET');
    if (!developerToken) missingEnv.push('GOOGLE_ADS_DEVELOPER_TOKEN');
    if (!envAccessToken && !envRefreshToken) {
      missingEnv.push(
        'GOOGLE_ADS_REFRESH_TOKEN (optional without OAuth app)'
      );
    }
    if (!customerId && (envAccessToken || envRefreshToken)) {
      missingEnv.push('GOOGLE_ADS_CUSTOMER_ID');
    }
  }

  return {
    configured: oauthAppReady || serviceTokenReady,
    missingEnv,
    clientId,
    hasClientSecret: Boolean(clientSecret),
    hasDeveloperToken: Boolean(developerToken),
    envAccessToken,
    envRefreshToken,
    customerId,
  };
}

export function isGoogleAdsConfigured(
  env: GoogleAdsEnv = process.env
): boolean {
  return getGoogleAdsAppConfig(env).configured;
}

/** Normalize customer id resource name helpers. */
export function customerResourceName(customerId: string): string {
  const id = customerId.replace(/-/g, '');
  return `customers/${id}`;
}

export function dollarsToMicros(amount: string): string {
  const n = Number.parseFloat(amount);
  if (!Number.isFinite(n) || n < 0) {
    return String(25_000_000); // $25 default
  }
  return String(Math.round(n * 1_000_000));
}
