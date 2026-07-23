/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Thin Google Ads API REST client.
 * Uses fetch only — no google-ads SDK dependency (repo preference for REST).
 */

import {
  GOOGLE_ADS_API_BASE,
  GOOGLE_OAUTH_TOKEN_URL,
  getGoogleAdsClientId,
  getGoogleAdsClientSecret,
  getGoogleAdsDeveloperToken,
  getGoogleAdsLoginCustomerId,
  type GoogleAdsEnv,
} from './config';

export class GoogleAdsApiError extends Error {
  readonly status: number;
  readonly body: string;
  readonly credentialError: boolean;

  constructor(
    message: string,
    opts: { status: number; body: string; credentialError?: boolean }
  ) {
    super(message);
    this.name = 'GoogleAdsApiError';
    this.status = opts.status;
    this.body = opts.body;
    this.credentialError =
      opts.credentialError ??
      (opts.status === 401 || opts.status === 403);
  }
}

export interface GoogleAdsTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
}

export async function exchangeGoogleAdsAuthorizationCode(input: {
  code: string;
  redirectUri: string;
  env?: GoogleAdsEnv;
  fetchImpl?: typeof fetch;
}): Promise<GoogleAdsTokenResponse> {
  const env = input.env ?? process.env;
  const clientId = getGoogleAdsClientId(env);
  const clientSecret = getGoogleAdsClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new GoogleAdsApiError(
      'Google Ads OAuth app is not configured (GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET).',
      { status: 0, body: '', credentialError: true }
    );
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });

  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GoogleAdsApiError(
      `Google token exchange failed (${res.status})`,
      {
        status: res.status,
        body: text,
        credentialError: res.status === 401 || res.status === 400,
      }
    );
  }
  return JSON.parse(text) as GoogleAdsTokenResponse;
}

export async function refreshGoogleAdsAccessToken(input: {
  refreshToken: string;
  env?: GoogleAdsEnv;
  fetchImpl?: typeof fetch;
}): Promise<GoogleAdsTokenResponse> {
  const env = input.env ?? process.env;
  const clientId = getGoogleAdsClientId(env);
  const clientSecret = getGoogleAdsClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new GoogleAdsApiError('Google Ads OAuth app is not configured.', {
      status: 0,
      body: '',
      credentialError: true,
    });
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });

  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GoogleAdsApiError(
      `Google token refresh failed (${res.status})`,
      {
        status: res.status,
        body: text,
        credentialError: true,
      }
    );
  }
  return JSON.parse(text) as GoogleAdsTokenResponse;
}

export interface GoogleAdsRequestOptions {
  accessToken: string;
  developerToken: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  body?: unknown;
  /** Optional MCC login-customer-id (digits). */
  loginCustomerId?: string | null;
  fetchImpl?: typeof fetch;
}

export interface GoogleAdsResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T | null;
  raw: string;
}

export async function googleAdsRequest<T = unknown>(
  opts: GoogleAdsRequestOptions
): Promise<GoogleAdsResponse<T>> {
  const method = opts.method ?? 'GET';
  const url = opts.path.startsWith('http')
    ? opts.path
    : `${GOOGLE_ADS_API_BASE}${opts.path.startsWith('/') ? '' : '/'}${opts.path}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.accessToken}`,
    'developer-token': opts.developerToken,
  };
  if (opts.loginCustomerId) {
    headers['login-customer-id'] = opts.loginCustomerId.replace(/-/g, '');
  }

  let body: string | undefined;
  if (opts.body !== undefined && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(url, { method, headers, body });
  const raw = await res.text();

  if (!res.ok) {
    let message = `Google Ads API ${method} ${opts.path} failed (${res.status})`;
    try {
      const errJson = JSON.parse(raw) as {
        error?: {
          message?: string;
          status?: string;
          details?: Array<{ errors?: Array<{ message?: string }> }>;
        };
        message?: string;
      };
      const detailMsg =
        errJson.error?.details?.[0]?.errors?.[0]?.message ||
        errJson.error?.message ||
        errJson.message;
      if (detailMsg) message = detailMsg;
    } catch {
      if (raw) message = `${message}: ${raw.slice(0, 200)}`;
    }
    throw new GoogleAdsApiError(message, {
      status: res.status,
      body: raw,
      credentialError: res.status === 401 || res.status === 403,
    });
  }

  let data: T | null = null;
  if (raw) {
    try {
      data = JSON.parse(raw) as T;
    } catch {
      data = null;
    }
  }

  return {
    status: res.status,
    headers: res.headers,
    data,
    raw,
  };
}

/**
 * Extract resource id from a Google resource name
 * (e.g. customers/123/campaigns/456 → "456").
 */
export function resourceIdFromName(resourceName: string | undefined | null): string | null {
  if (!resourceName) return null;
  const m = resourceName.match(/\/(\d+)\s*$/);
  return m ? m[1] : null;
}

/** List accessible customer resource names for the token. */
export async function listAccessibleCustomers(
  accessToken: string,
  developerToken: string,
  fetchImpl?: typeof fetch
): Promise<string[]> {
  const res = await googleAdsRequest<{ resourceNames?: string[] }>({
    accessToken,
    developerToken,
    method: 'GET',
    path: '/customers:listAccessibleCustomers',
    fetchImpl,
  });
  return res.data?.resourceNames ?? [];
}

/**
 * Pick a single customer id from listAccessibleCustomers results when env
 * does not pin one. Returns digits-only id or null.
 */
export function pickCustomerIdFromResourceNames(
  resourceNames: string[]
): string | null {
  const ids: string[] = [];
  for (const name of resourceNames) {
    const m = name.match(/customers\/(\d+)/);
    if (m) ids.push(m[1]);
  }
  if (ids.length === 1) return ids[0];
  return null;
}

export function resolveDeveloperToken(
  env: GoogleAdsEnv = process.env
): string | null {
  return getGoogleAdsDeveloperToken(env);
}

export function resolveLoginCustomerId(
  env: GoogleAdsEnv = process.env,
  connectionLoginId?: string | null
): string | null {
  return connectionLoginId ?? getGoogleAdsLoginCustomerId(env);
}
