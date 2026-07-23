/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Thin Meta Graph API REST client (Marketing API).
 * Uses fetch only — no SDK dependency (repo preference for REST over SDKs).
 */

import {
  META_GRAPH_BASE,
  META_OAUTH_TOKEN_URL,
  getMetaAppId,
  getMetaAppSecret,
  normalizeMetaAdAccountId,
  type MetaEnv,
} from './config';

export class MetaApiError extends Error {
  readonly status: number;
  readonly body: string;
  readonly credentialError: boolean;

  constructor(
    message: string,
    opts: { status: number; body: string; credentialError?: boolean }
  ) {
    super(message);
    this.name = 'MetaApiError';
    this.status = opts.status;
    this.body = opts.body;
    this.credentialError =
      opts.credentialError ??
      (opts.status === 401 || opts.status === 403);
  }
}

export interface MetaTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
}

export async function exchangeMetaAuthorizationCode(input: {
  code: string;
  redirectUri: string;
  env?: MetaEnv;
  fetchImpl?: typeof fetch;
}): Promise<MetaTokenResponse> {
  const env = input.env ?? process.env;
  const appId = getMetaAppId(env);
  const appSecret = getMetaAppSecret(env);
  if (!appId || !appSecret) {
    throw new MetaApiError(
      'Meta OAuth app is not configured (META_APP_ID / META_APP_SECRET).',
      { status: 0, body: '', credentialError: true }
    );
  }

  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    redirect_uri: input.redirectUri,
    code: input.code,
  });

  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${META_OAUTH_TOKEN_URL}?${params.toString()}`, {
    method: 'GET',
  });
  const text = await res.text();
  if (!res.ok) {
    throw new MetaApiError(`Meta token exchange failed (${res.status})`, {
      status: res.status,
      body: text,
      credentialError: res.status === 401 || res.status === 400,
    });
  }
  const shortLived = JSON.parse(text) as MetaTokenResponse;
  // Prefer long-lived user tokens (~60 days) when possible.
  try {
    return await exchangeMetaLongLivedToken({
      shortLivedToken: shortLived.access_token,
      env,
      fetchImpl,
    });
  } catch {
    return shortLived;
  }
}

export async function exchangeMetaLongLivedToken(input: {
  shortLivedToken: string;
  env?: MetaEnv;
  fetchImpl?: typeof fetch;
}): Promise<MetaTokenResponse> {
  const env = input.env ?? process.env;
  const appId = getMetaAppId(env);
  const appSecret = getMetaAppSecret(env);
  if (!appId || !appSecret) {
    throw new MetaApiError('Meta OAuth app is not configured.', {
      status: 0,
      body: '',
      credentialError: true,
    });
  }

  const params = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: input.shortLivedToken,
  });

  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${META_OAUTH_TOKEN_URL}?${params.toString()}`, {
    method: 'GET',
  });
  const text = await res.text();
  if (!res.ok) {
    throw new MetaApiError(`Meta long-lived token exchange failed (${res.status})`, {
      status: res.status,
      body: text,
      credentialError: true,
    });
  }
  return JSON.parse(text) as MetaTokenResponse;
}

export interface MetaRequestOptions {
  accessToken: string;
  method?: 'GET' | 'POST' | 'DELETE';
  path: string;
  /** Query params (GET) or form fields (POST). */
  params?: Record<string, string | undefined>;
  /** POST body fields — objects are JSON-stringified. */
  body?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

export interface MetaResponse<T = unknown> {
  status: number;
  data: T | null;
  raw: string;
}

function graphErrorMessage(raw: string, status: number): string {
  try {
    const parsed = JSON.parse(raw) as {
      error?: {
        message?: string;
        error_user_msg?: string;
        type?: string;
        code?: number;
      };
    };
    if (parsed.error?.error_user_msg?.trim()) {
      return parsed.error.error_user_msg.trim();
    }
    if (parsed.error?.message?.trim()) return parsed.error.message.trim();
  } catch {
    // fall through
  }
  if (raw) return `Meta Graph API failed (HTTP ${status}): ${raw.slice(0, 200)}`;
  return `Meta Graph API failed (HTTP ${status})`;
}

export async function metaRequest<T = unknown>(
  opts: MetaRequestOptions
): Promise<MetaResponse<T>> {
  const method = opts.method ?? 'GET';
  const url = new URL(
    opts.path.startsWith('http')
      ? opts.path
      : `${META_GRAPH_BASE}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`
  );

  const fetchImpl = opts.fetchImpl ?? fetch;
  let res: Response;

  if (method === 'GET') {
    url.searchParams.set('access_token', opts.accessToken);
    if (opts.params) {
      for (const [key, value] of Object.entries(opts.params)) {
        if (value !== undefined && value !== '') {
          url.searchParams.set(key, value);
        }
      }
    }
    res = await fetchImpl(url.toString(), { method: 'GET' });
  } else {
    const form = new URLSearchParams();
    form.set('access_token', opts.accessToken);
    if (opts.params) {
      for (const [key, value] of Object.entries(opts.params)) {
        if (value !== undefined && value !== '') form.set(key, value);
      }
    }
    if (opts.body) {
      for (const [key, value] of Object.entries(opts.body)) {
        if (value === undefined || value === null) continue;
        form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
      }
    }
    res = await fetchImpl(url.toString(), {
      method,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  }

  const raw = await res.text();

  if (!res.ok) {
    throw new MetaApiError(graphErrorMessage(raw, res.status), {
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

  // Graph sometimes returns 200 with an error object
  if (
    data &&
    typeof data === 'object' &&
    'error' in data &&
    (data as { error?: unknown }).error
  ) {
    throw new MetaApiError(graphErrorMessage(raw, res.status), {
      status: res.status,
      body: raw,
      credentialError: false,
    });
  }

  return { status: res.status, data, raw };
}

/** List ad accounts the token can manage. */
export async function listMetaAdAccounts(
  accessToken: string,
  fetchImpl?: typeof fetch
): Promise<Array<{ id: string; name: string; accountStatus?: number }>> {
  const res = await metaRequest<{
    data?: Array<{
      id?: string;
      account_id?: string;
      name?: string;
      account_status?: number;
    }>;
  }>({
    accessToken,
    path: '/me/adaccounts',
    params: {
      fields: 'id,account_id,name,account_status',
      limit: '50',
    },
    fetchImpl,
  });

  const rows = res.data?.data ?? [];
  const accounts: Array<{ id: string; name: string; accountStatus?: number }> =
    [];
  for (const row of rows) {
    const rawId = row.id || (row.account_id ? `act_${row.account_id}` : null);
    if (!rawId) continue;
    const id = normalizeMetaAdAccountId(rawId);
    accounts.push({
      id,
      name: row.name ?? id,
      ...(row.account_status != null
        ? { accountStatus: row.account_status }
        : {}),
    });
  }
  return accounts;
}

/** List Facebook Pages the user can manage (for link-ad creatives). */
export async function listMetaPages(
  accessToken: string,
  fetchImpl?: typeof fetch
): Promise<Array<{ id: string; name: string }>> {
  const res = await metaRequest<{
    data?: Array<{ id?: string; name?: string }>;
  }>({
    accessToken,
    path: '/me/accounts',
    params: {
      fields: 'id,name',
      limit: '50',
    },
    fetchImpl,
  });

  const rows = res.data?.data ?? [];
  return rows
    .filter((r): r is { id: string; name?: string } => Boolean(r.id))
    .map((r) => ({ id: r.id, name: r.name ?? r.id }));
}
