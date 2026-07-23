/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Thin LinkedIn Marketing API REST client (Campaign Manager).
 * Uses fetch only — no SDK dependency (repo preference for REST over SDKs).
 */

import {
  LINKEDIN_API_BASE,
  LINKEDIN_MARKETING_VERSION,
  LINKEDIN_OAUTH_TOKEN_URL,
  getLinkedInClientId,
  getLinkedInClientSecret,
  type LinkedInEnv,
} from './config';

export class LinkedInApiError extends Error {
  readonly status: number;
  readonly body: string;
  readonly credentialError: boolean;

  constructor(
    message: string,
    opts: { status: number; body: string; credentialError?: boolean }
  ) {
    super(message);
    this.name = 'LinkedInApiError';
    this.status = opts.status;
    this.body = opts.body;
    this.credentialError =
      opts.credentialError ??
      (opts.status === 401 || opts.status === 403);
  }
}

export interface LinkedInTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

export async function exchangeLinkedInAuthorizationCode(input: {
  code: string;
  redirectUri: string;
  env?: LinkedInEnv;
  fetchImpl?: typeof fetch;
}): Promise<LinkedInTokenResponse> {
  const env = input.env ?? process.env;
  const clientId = getLinkedInClientId(env);
  const clientSecret = getLinkedInClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new LinkedInApiError(
      'LinkedIn OAuth app is not configured (LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET).',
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
  const res = await fetchImpl(LINKEDIN_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new LinkedInApiError(
      `LinkedIn token exchange failed (${res.status})`,
      {
        status: res.status,
        body: text,
        credentialError: res.status === 401 || res.status === 400,
      }
    );
  }
  return JSON.parse(text) as LinkedInTokenResponse;
}

export async function refreshLinkedInAccessToken(input: {
  refreshToken: string;
  env?: LinkedInEnv;
  fetchImpl?: typeof fetch;
}): Promise<LinkedInTokenResponse> {
  const env = input.env ?? process.env;
  const clientId = getLinkedInClientId(env);
  const clientSecret = getLinkedInClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new LinkedInApiError(
      'LinkedIn OAuth app is not configured.',
      { status: 0, body: '', credentialError: true }
    );
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });

  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(LINKEDIN_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new LinkedInApiError(
      `LinkedIn token refresh failed (${res.status})`,
      {
        status: res.status,
        body: text,
        credentialError: true,
      }
    );
  }
  return JSON.parse(text) as LinkedInTokenResponse;
}

export interface LinkedInRequestOptions {
  accessToken: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  body?: unknown;
  /** Extra headers (e.g. X-RestLi-Method). */
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  /** API version header override. */
  version?: string;
}

export interface LinkedInResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T | null;
  raw: string;
  /** Rest.li created entity id from x-restli-id / Location. */
  createdId: string | null;
}

function extractCreatedId(headers: Headers, raw: string): string | null {
  const restli =
    headers.get('x-restli-id') ||
    headers.get('X-RestLi-Id') ||
    headers.get('x-linkedin-id');
  if (restli) return restli.replace(/^urn:li:[^:]+:/, '');

  const location = headers.get('location') || headers.get('Location');
  if (location) {
    const m = location.match(/\/(\d+)\s*$/);
    if (m) return m[1];
    const urn = location.match(/urn:li:[^:]+:(\d+)/);
    if (urn) return urn[1];
  }

  try {
    const parsed = JSON.parse(raw) as { id?: string | number };
    if (parsed?.id != null) return String(parsed.id).replace(/^urn:li:[^:]+:/, '');
  } catch {
    // ignore
  }
  return null;
}

export async function linkedInRequest<T = unknown>(
  opts: LinkedInRequestOptions
): Promise<LinkedInResponse<T>> {
  const method = opts.method ?? 'GET';
  const url = opts.path.startsWith('http')
    ? opts.path
    : `${LINKEDIN_API_BASE}${opts.path.startsWith('/') ? '' : '/'}${opts.path}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.accessToken}`,
    'LinkedIn-Version': opts.version ?? LINKEDIN_MARKETING_VERSION,
    'X-Restli-Protocol-Version': '2.0.0',
    ...(opts.headers ?? {}),
  };

  let body: string | undefined;
  if (opts.body !== undefined && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(url, { method, headers, body });
  const raw = await res.text();

  if (!res.ok) {
    let message = `LinkedIn API ${method} ${opts.path} failed (${res.status})`;
    try {
      const errJson = JSON.parse(raw) as {
        message?: string;
        error?: string;
        error_description?: string;
      };
      message =
        errJson.message ||
        errJson.error_description ||
        errJson.error ||
        message;
    } catch {
      if (raw) message = `${message}: ${raw.slice(0, 200)}`;
    }
    throw new LinkedInApiError(message, {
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
    createdId: extractCreatedId(res.headers, raw),
  };
}

/** List ad accounts the token can manage. */
export async function listAdAccounts(
  accessToken: string,
  fetchImpl?: typeof fetch
): Promise<Array<{ id: string; name: string; status?: string }>> {
  const res = await linkedInRequest<{
    elements?: Array<{
      id?: number | string;
      name?: string;
      status?: string;
      reference?: string;
    }>;
  }>({
    accessToken,
    path: '/adAccounts?q=search&search=(status:(values:List(ACTIVE,DRAFT)))&pageSize=50',
    fetchImpl,
  });

  const elements = res.data?.elements ?? [];
  const accounts: Array<{ id: string; name: string; status?: string }> = [];
  for (const el of elements) {
    if (el.id == null) continue;
    const id = String(el.id);
    accounts.push({
      id,
      name: el.name ?? `Account ${id}`,
      ...(el.status ? { status: el.status } : {}),
    });
  }
  return accounts;
}
