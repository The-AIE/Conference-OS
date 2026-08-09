/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Persist and resolve LinkedIn Marketing OAuth connection (#440).
 * Tokens live in LinkedInMarketingConnection (not EventIntegration.config).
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
  getLinkedInAdAccountId,
  getLinkedInAppConfig,
  getLinkedInEnvAccessToken,
  getLinkedInOrganizationUrn,
  type LinkedInEnv,
} from './config';
import {
  LinkedInApiError,
  refreshLinkedInAccessToken,
} from './client';
import type { AdChannelConnectionState } from '../types';

export type ConnectionRow = {
  id: string;
  adAccountId: string | null;
  organizationUrn: string | null;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date | null;
  scopes: string | null;
  status: string;
  lastError: string | null;
  connectedByClerkId: string | null;
};

function openLinkedInTokens<T extends { accessToken: string; refreshToken: string | null }>(
  row: T
): T {
  return {
    ...row,
    accessToken: openField(row.accessToken, FIELD_AAD.LINKEDIN_ACCESS_TOKEN) ?? '',
    refreshToken: openField(row.refreshToken, FIELD_AAD.LINKEDIN_REFRESH_TOKEN),
  };
}

/** Active connection row, if any (singleton org-level connection). */
export async function getLinkedInConnection(): Promise<ConnectionRow | null> {
  const row = await prisma.linkedInMarketingConnection.findFirst({
    where: { status: { not: 'DISCONNECTED' } },
    orderBy: { updatedAt: 'desc' },
  });
  return row ? openLinkedInTokens(row) : null;
}

export async function upsertLinkedInConnection(input: {
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds?: number | null;
  scopes?: string | null;
  adAccountId?: string | null;
  organizationUrn?: string | null;
  connectedByClerkId?: string | null;
  status?: string;
  lastError?: string | null;
}): Promise<ConnectionRow> {
  const existing = await prisma.linkedInMarketingConnection.findFirst({
    orderBy: { updatedAt: 'desc' },
  });

  const tokenExpiresAt =
    input.expiresInSeconds != null && input.expiresInSeconds > 0
      ? new Date(Date.now() + input.expiresInSeconds * 1000)
      : existing?.tokenExpiresAt ?? null;

  const refreshPlain =
    input.refreshToken !== undefined
      ? input.refreshToken
      : openField(existing?.refreshToken, FIELD_AAD.LINKEDIN_REFRESH_TOKEN);

  const data = {
    accessToken:
      sealField(input.accessToken, FIELD_AAD.LINKEDIN_ACCESS_TOKEN) ?? '',
    refreshToken: sealField(refreshPlain, FIELD_AAD.LINKEDIN_REFRESH_TOKEN),
    tokenExpiresAt,
    scopes: input.scopes ?? existing?.scopes ?? null,
    adAccountId:
      input.adAccountId !== undefined
        ? input.adAccountId
        : existing?.adAccountId ?? getLinkedInAdAccountId(),
    organizationUrn:
      input.organizationUrn !== undefined
        ? input.organizationUrn
        : existing?.organizationUrn ?? getLinkedInOrganizationUrn(),
    connectedByClerkId:
      input.connectedByClerkId ?? existing?.connectedByClerkId ?? null,
    status: input.status ?? 'CONNECTED',
    lastError: input.lastError ?? null,
  };

  if (existing) {
    const updated = await prisma.linkedInMarketingConnection.update({
      where: { id: existing.id },
      data,
    });
    return openLinkedInTokens(updated);
  }

  const created = await prisma.linkedInMarketingConnection.create({ data });
  return openLinkedInTokens(created);
}

export async function disconnectLinkedInConnection(): Promise<void> {
  const existing = await prisma.linkedInMarketingConnection.findFirst({
    orderBy: { updatedAt: 'desc' },
  });
  if (!existing) return;
  await prisma.linkedInMarketingConnection.update({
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

export async function updateLinkedInConnectionAccount(input: {
  adAccountId: string;
  organizationUrn?: string | null;
}): Promise<ConnectionRow | null> {
  const existing = await getLinkedInConnection();
  if (!existing) return null;
  return prisma.linkedInMarketingConnection.update({
    where: { id: existing.id },
    data: {
      adAccountId: input.adAccountId,
      organizationUrn:
        input.organizationUrn !== undefined
          ? input.organizationUrn
          : existing.organizationUrn,
      status: 'CONNECTED',
      lastError: null,
    },
  });
}

/**
 * Resolve a usable access token: DB connection (refresh if near expiry),
 * else LINKEDIN_ACCESS_TOKEN env shortcut.
 */
export async function resolveLinkedInAccessToken(
  env: LinkedInEnv = process.env,
  fetchImpl?: typeof fetch
): Promise<
  | { ok: true; accessToken: string; source: 'db' | 'env'; adAccountId: string | null }
  | { ok: false; error: string; credentialError: true | false }
> {
  // Organizer toggle is authoritative when the settings row exists (#1219).
  // Off means the account is not used downstream — not merely hidden in UI.
  if (!(await isAdsChannelEnabledForSite('linkedin'))) {
    return {
      ok: false,
      error: channelDisabledMessage('linkedin'),
      credentialError: false,
    };
  }

  const row = await getLinkedInConnection();
  if (row?.accessToken && row.status === 'CONNECTED') {
    const expiresSoon =
      row.tokenExpiresAt &&
      row.tokenExpiresAt.getTime() < Date.now() + 60_000;

    if (expiresSoon && row.refreshToken) {
      try {
        const refreshed = await refreshLinkedInAccessToken({
          refreshToken: row.refreshToken,
          env,
          fetchImpl,
        });
        await upsertLinkedInConnection({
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
          adAccountId: row.adAccountId ?? getLinkedInAdAccountId(env),
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Token refresh failed';
        await prisma.linkedInMarketingConnection.update({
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
      adAccountId: row.adAccountId ?? getLinkedInAdAccountId(env),
    };
  }

  const envToken = getLinkedInEnvAccessToken(env);
  if (envToken) {
    return {
      ok: true,
      accessToken: envToken,
      source: 'env',
      adAccountId: getLinkedInAdAccountId(env),
    };
  }

  const config = getLinkedInAppConfig(env);
  if (!config.configured) {
    return {
      ok: false,
      error:
        config.missingEnv.length > 0
          ? `LinkedIn Marketing is not configured. Missing: ${config.missingEnv.join(', ')}`
          : 'LinkedIn Marketing is not configured.',
      credentialError: true,
    };
  }

  return {
    ok: false,
    error:
      'LinkedIn Marketing app is configured but not connected. Complete OAuth connect or set LINKEDIN_ACCESS_TOKEN.',
    credentialError: true,
  };
}

export async function getLinkedInConnectionState(
  env: LinkedInEnv = process.env
): Promise<AdChannelConnectionState> {
  const config = getLinkedInAppConfig(env);
  const row = await getLinkedInConnection().catch(() => null);
  const envToken = getLinkedInEnvAccessToken(env);

  if (!config.configured) {
    return {
      channel: 'linkedin',
      configured: false,
      connected: false,
      status: 'not_configured',
      statusDetail:
        config.missingEnv.length > 0
          ? `Missing env: ${config.missingEnv.join(', ')}. Set LinkedIn Marketing OAuth app credentials (or LINKEDIN_ACCESS_TOKEN + LINKEDIN_AD_ACCOUNT_ID) in deployment.`
          : 'LinkedIn Marketing credentials are not configured.',
      missingEnv: config.missingEnv,
      accountLabel: null,
    };
  }

  if (row?.status === 'ERROR') {
    return {
      channel: 'linkedin',
      configured: true,
      connected: false,
      status: 'error',
      statusDetail:
        row.lastError ||
        'LinkedIn connection is in an error state. Disconnect and reconnect.',
      accountLabel: row.adAccountId
        ? `Ad account ${row.adAccountId}`
        : null,
      missingEnv: [],
    };
  }

  if (row?.status === 'CONNECTED' && row.accessToken) {
    return {
      channel: 'linkedin',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: row.adAccountId
        ? `Connected via OAuth. Ad account ${row.adAccountId}.`
        : 'Connected via OAuth. Select an ad account to create campaigns.',
      accountLabel: row.adAccountId
        ? `Ad account ${row.adAccountId}`
        : 'OAuth connected (no ad account)',
      missingEnv: [],
    };
  }

  if (envToken) {
    const adAccountId = getLinkedInAdAccountId(env);
    return {
      channel: 'linkedin',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: adAccountId
        ? `Connected via LINKEDIN_ACCESS_TOKEN. Ad account ${adAccountId}.`
        : 'LINKEDIN_ACCESS_TOKEN is set but LINKEDIN_AD_ACCOUNT_ID is missing.',
      accountLabel: adAccountId
        ? `Ad account ${adAccountId}`
        : null,
      missingEnv: adAccountId ? [] : ['LINKEDIN_AD_ACCOUNT_ID'],
    };
  }

  return {
    channel: 'linkedin',
    configured: true,
    connected: false,
    status: 'disconnected',
    statusDetail:
      'LinkedIn Marketing app credentials are present. Connect with OAuth to authorize Campaign Manager access.',
    accountLabel: null,
    missingEnv: [],
  };
}

export function toCredentialError(err: unknown): {
  message: string;
  credentialError: boolean;
} {
  if (err instanceof LinkedInApiError) {
    return { message: err.message, credentialError: err.credentialError };
  }
  if (err instanceof Error) {
    return { message: err.message, credentialError: false };
  }
  return { message: 'Unknown LinkedIn error', credentialError: false };
}
