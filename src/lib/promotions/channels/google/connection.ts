/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Persist and resolve Google Ads OAuth connection (#439).
 * Tokens live in GoogleAdsConnection (not EventIntegration.config).
 * Access/refresh tokens are sealed at rest with SECRETS_ENCRYPTION_KEY (#95).
 */

import 'server-only';

import { prisma } from '@/lib/db';
import { FIELD_AAD, openField, sealField } from '@/lib/field-encryption';
import {
  isAdsChannelEnabledForSite,
} from '@/lib/site-integration-settings';
import {
  channelDisabledMessage,
} from '@/lib/promotions/ads-channel-toggles';
import {
  getGoogleAdsAppConfig,
  getGoogleAdsCustomerId,
  getGoogleAdsEnvAccessToken,
  getGoogleAdsEnvRefreshToken,
  getGoogleAdsLoginCustomerId,
  type GoogleAdsEnv,
} from './config';
import {
  GoogleAdsApiError,
  refreshGoogleAdsAccessToken,
} from './client';
import type { AdChannelConnectionState } from '../types';

export type GoogleAdsConnectionRow = {
  id: string;
  customerId: string | null;
  loginCustomerId: string | null;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date | null;
  scopes: string | null;
  status: string;
  lastError: string | null;
  connectedByClerkId: string | null;
};

function openGoogleAdsTokens<
  T extends { accessToken: string; refreshToken: string | null },
>(row: T): T {
  return {
    ...row,
    accessToken:
      openField(row.accessToken, FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN) ?? '',
    refreshToken: openField(
      row.refreshToken,
      FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN
    ),
  };
}

/** Active connection row, if any (singleton org-level connection). */
export async function getGoogleAdsConnection(): Promise<GoogleAdsConnectionRow | null> {
  const row = await prisma.googleAdsConnection.findFirst({
    where: { status: { not: 'DISCONNECTED' } },
    orderBy: { updatedAt: 'desc' },
  });
  return row ? openGoogleAdsTokens(row) : null;
}

export async function upsertGoogleAdsConnection(input: {
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds?: number | null;
  scopes?: string | null;
  customerId?: string | null;
  loginCustomerId?: string | null;
  connectedByClerkId?: string | null;
  status?: string;
  lastError?: string | null;
}): Promise<GoogleAdsConnectionRow> {
  const existing = await prisma.googleAdsConnection.findFirst({
    orderBy: { updatedAt: 'desc' },
  });

  const tokenExpiresAt =
    input.expiresInSeconds != null && input.expiresInSeconds > 0
      ? new Date(Date.now() + input.expiresInSeconds * 1000)
      : existing?.tokenExpiresAt ?? null;

  const refreshPlain =
    input.refreshToken !== undefined
      ? input.refreshToken
      : openField(existing?.refreshToken, FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN);

  const data = {
    accessToken:
      sealField(input.accessToken, FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN) ?? '',
    refreshToken: sealField(refreshPlain, FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN),
    tokenExpiresAt,
    scopes: input.scopes ?? existing?.scopes ?? null,
    customerId:
      input.customerId !== undefined
        ? input.customerId
        : existing?.customerId ?? getGoogleAdsCustomerId(),
    loginCustomerId:
      input.loginCustomerId !== undefined
        ? input.loginCustomerId
        : existing?.loginCustomerId ?? getGoogleAdsLoginCustomerId(),
    connectedByClerkId:
      input.connectedByClerkId ?? existing?.connectedByClerkId ?? null,
    status: input.status ?? 'CONNECTED',
    lastError: input.lastError ?? null,
  };

  if (existing) {
    const updated = await prisma.googleAdsConnection.update({
      where: { id: existing.id },
      data,
    });
    return openGoogleAdsTokens(updated);
  }

  const created = await prisma.googleAdsConnection.create({ data });
  return openGoogleAdsTokens(created);
}

export async function disconnectGoogleAdsConnection(): Promise<void> {
  const existing = await prisma.googleAdsConnection.findFirst({
    orderBy: { updatedAt: 'desc' },
  });
  if (!existing) return;
  await prisma.googleAdsConnection.update({
    where: { id: existing.id },
    data: {
      status: 'DISCONNECTED',
      accessToken: '',
      refreshToken: null,
      tokenExpiresAt: null,
      lastError: null,
    },
  });
}

export async function updateGoogleAdsConnectionCustomer(input: {
  customerId: string;
  loginCustomerId?: string | null;
}): Promise<GoogleAdsConnectionRow | null> {
  const existing = await getGoogleAdsConnection();
  if (!existing) return null;
  return prisma.googleAdsConnection.update({
    where: { id: existing.id },
    data: {
      customerId: input.customerId.replace(/-/g, ''),
      loginCustomerId:
        input.loginCustomerId !== undefined
          ? input.loginCustomerId
          : existing.loginCustomerId,
      status: 'CONNECTED',
      lastError: null,
    },
  });
}

/**
 * Resolve a usable access token: DB connection (refresh if near expiry),
 * else GOOGLE_ADS_ACCESS_TOKEN, else refresh via GOOGLE_ADS_REFRESH_TOKEN.
 */
export async function resolveGoogleAdsAccessToken(
  env: GoogleAdsEnv = process.env,
  fetchImpl?: typeof fetch
): Promise<
  | {
      ok: true;
      accessToken: string;
      source: 'db' | 'env';
      customerId: string | null;
      loginCustomerId: string | null;
    }
  | { ok: false; error: string; credentialError: true | false }
> {
  // Organizer toggle is authoritative when the settings row exists (#1219).
  // Off means the account is not used downstream — not merely hidden in UI.
  if (!(await isAdsChannelEnabledForSite('google'))) {
    return {
      ok: false,
      error: channelDisabledMessage('google'),
      credentialError: false,
    };
  }

  const row = await getGoogleAdsConnection();
  if (row?.accessToken && row.status === 'CONNECTED') {
    const expiresSoon =
      row.tokenExpiresAt &&
      row.tokenExpiresAt.getTime() < Date.now() + 60_000;

    if (expiresSoon && row.refreshToken) {
      try {
        const refreshed = await refreshGoogleAdsAccessToken({
          refreshToken: row.refreshToken,
          env,
          fetchImpl,
        });
        await upsertGoogleAdsConnection({
          accessToken: refreshed.access_token,
          refreshToken: refreshed.refresh_token ?? row.refreshToken,
          expiresInSeconds: refreshed.expires_in,
          scopes: refreshed.scope ?? row.scopes,
          status: 'CONNECTED',
          lastError: null,
        });
        return {
          ok: true,
          accessToken: refreshed.access_token,
          source: 'db',
          customerId: row.customerId ?? getGoogleAdsCustomerId(env),
          loginCustomerId:
            row.loginCustomerId ?? getGoogleAdsLoginCustomerId(env),
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Token refresh failed';
        await prisma.googleAdsConnection.update({
          where: { id: row.id },
          data: { status: 'ERROR', lastError: message },
        });
        return { ok: false, error: message, credentialError: true };
      }
    }

    return {
      ok: true,
      accessToken: row.accessToken,
      source: 'db',
      customerId: row.customerId ?? getGoogleAdsCustomerId(env),
      loginCustomerId:
        row.loginCustomerId ?? getGoogleAdsLoginCustomerId(env),
    };
  }

  const envToken = getGoogleAdsEnvAccessToken(env);
  if (envToken) {
    return {
      ok: true,
      accessToken: envToken,
      source: 'env',
      customerId: getGoogleAdsCustomerId(env),
      loginCustomerId: getGoogleAdsLoginCustomerId(env),
    };
  }

  const envRefresh = getGoogleAdsEnvRefreshToken(env);
  if (envRefresh) {
    try {
      const refreshed = await refreshGoogleAdsAccessToken({
        refreshToken: envRefresh,
        env,
        fetchImpl,
      });
      return {
        ok: true,
        accessToken: refreshed.access_token,
        source: 'env',
        customerId: getGoogleAdsCustomerId(env),
        loginCustomerId: getGoogleAdsLoginCustomerId(env),
      };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Env refresh token failed';
      return { ok: false, error: message, credentialError: true };
    }
  }

  const config = getGoogleAdsAppConfig(env);
  if (!config.configured) {
    return {
      ok: false,
      error:
        config.missingEnv.length > 0
          ? `Google Ads is not configured. Missing: ${config.missingEnv.join(', ')}`
          : 'Google Ads is not configured.',
      credentialError: true,
    };
  }

  return {
    ok: false,
    error:
      'Google Ads app is configured but not connected. Complete OAuth connect or set GOOGLE_ADS_REFRESH_TOKEN / GOOGLE_ADS_ACCESS_TOKEN.',
    credentialError: true,
  };
}

export async function getGoogleAdsConnectionState(
  env: GoogleAdsEnv = process.env
): Promise<AdChannelConnectionState> {
  const config = getGoogleAdsAppConfig(env);
  const row = await getGoogleAdsConnection().catch(() => null);
  const envToken = getGoogleAdsEnvAccessToken(env);
  const envRefresh = getGoogleAdsEnvRefreshToken(env);

  if (!config.configured) {
    return {
      channel: 'google',
      configured: false,
      connected: false,
      status: 'not_configured',
      statusDetail:
        config.missingEnv.length > 0
          ? `Missing env: ${config.missingEnv.join(', ')}. Set Google Ads OAuth app credentials + developer token (or refresh token + customer id) in deployment.`
          : 'Google Ads credentials are not configured.',
      missingEnv: config.missingEnv,
      accountLabel: null,
    };
  }

  if (row?.status === 'ERROR') {
    return {
      channel: 'google',
      configured: true,
      connected: false,
      status: 'error',
      statusDetail:
        row.lastError ||
        'Google Ads connection is in an error state. Disconnect and reconnect.',
      accountLabel: row.customerId
        ? `Customer ${row.customerId}`
        : null,
      missingEnv: [],
    };
  }

  if (row?.status === 'CONNECTED' && row.accessToken) {
    return {
      channel: 'google',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: row.customerId
        ? `Connected via OAuth. Customer ${row.customerId}.`
        : 'Connected via OAuth. Select a customer id to create campaigns.',
      accountLabel: row.customerId
        ? `Customer ${row.customerId}`
        : 'OAuth connected (no customer id)',
      missingEnv: [],
    };
  }

  if (envToken || envRefresh) {
    const customerId = getGoogleAdsCustomerId(env);
    return {
      channel: 'google',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: customerId
        ? `Connected via env token. Customer ${customerId}.`
        : 'Env token is set but GOOGLE_ADS_CUSTOMER_ID is missing.',
      accountLabel: customerId ? `Customer ${customerId}` : null,
      missingEnv: customerId ? [] : ['GOOGLE_ADS_CUSTOMER_ID'],
    };
  }

  return {
    channel: 'google',
    configured: true,
    connected: false,
    status: 'disconnected',
    statusDetail:
      'Google Ads app credentials are present. Connect with OAuth to authorize Google Ads access.',
    accountLabel: null,
    missingEnv: [],
  };
}

export function toCredentialError(err: unknown): {
  message: string;
  credentialError: boolean;
} {
  if (err instanceof GoogleAdsApiError) {
    return { message: err.message, credentialError: err.credentialError };
  }
  if (err instanceof Error) {
    return { message: err.message, credentialError: false };
  }
  return { message: 'Unknown Google Ads error', credentialError: false };
}
