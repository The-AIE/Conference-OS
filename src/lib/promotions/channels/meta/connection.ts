/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Persist and resolve Meta Marketing OAuth connection (#438).
 * Tokens live in MetaMarketingConnection (not EventIntegration.config).
 * Access tokens are sealed at rest with SECRETS_ENCRYPTION_KEY (#95).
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
  getMetaAdAccountId,
  getMetaAppConfig,
  getMetaEnvAccessToken,
  getMetaPageId,
  type MetaEnv,
} from './config';
import { MetaApiError } from './client';
import type { AdChannelConnectionState } from '../types';

export type MetaConnectionRow = {
  id: string;
  adAccountId: string | null;
  pageId: string | null;
  accessToken: string;
  tokenExpiresAt: Date | null;
  scopes: string | null;
  status: string;
  lastError: string | null;
  connectedByClerkId: string | null;
};

function openMetaTokens<T extends { accessToken: string }>(row: T): T {
  return {
    ...row,
    accessToken: openField(row.accessToken, FIELD_AAD.META_ACCESS_TOKEN) ?? '',
  };
}

/** Active connection row, if any (singleton org-level connection). */
export async function getMetaConnection(): Promise<MetaConnectionRow | null> {
  const row = await prisma.metaMarketingConnection.findFirst({
    where: { status: { not: 'DISCONNECTED' } },
    orderBy: { updatedAt: 'desc' },
  });
  return row ? openMetaTokens(row) : null;
}

export async function upsertMetaConnection(input: {
  accessToken: string;
  expiresInSeconds?: number | null;
  scopes?: string | null;
  adAccountId?: string | null;
  pageId?: string | null;
  connectedByClerkId?: string | null;
  status?: string;
  lastError?: string | null;
}): Promise<MetaConnectionRow> {
  const existing = await prisma.metaMarketingConnection.findFirst({
    orderBy: { updatedAt: 'desc' },
  });

  const tokenExpiresAt =
    input.expiresInSeconds != null && input.expiresInSeconds > 0
      ? new Date(Date.now() + input.expiresInSeconds * 1000)
      : (existing?.tokenExpiresAt ?? null);

  const data = {
    accessToken:
      sealField(input.accessToken, FIELD_AAD.META_ACCESS_TOKEN) ?? '',
    tokenExpiresAt,
    scopes: input.scopes ?? existing?.scopes ?? null,
    adAccountId:
      input.adAccountId !== undefined
        ? input.adAccountId
        : (existing?.adAccountId ?? getMetaAdAccountId()),
    pageId:
      input.pageId !== undefined
        ? input.pageId
        : (existing?.pageId ?? getMetaPageId()),
    connectedByClerkId:
      input.connectedByClerkId ?? existing?.connectedByClerkId ?? null,
    status: input.status ?? 'CONNECTED',
    lastError: input.lastError ?? null,
  };

  if (existing) {
    const updated = await prisma.metaMarketingConnection.update({
      where: { id: existing.id },
      data,
    });
    return openMetaTokens(updated);
  }

  const created = await prisma.metaMarketingConnection.create({ data });
  return openMetaTokens(created);
}

export async function disconnectMetaConnection(): Promise<void> {
  const existing = await prisma.metaMarketingConnection.findFirst({
    orderBy: { updatedAt: 'desc' },
  });
  if (!existing) return;
  await prisma.metaMarketingConnection.update({
    where: { id: existing.id },
    data: {
      status: 'DISCONNECTED',
      accessToken: '',
      tokenExpiresAt: null,
      lastError: null,
    },
  });
}

export async function updateMetaConnectionAccount(input: {
  adAccountId: string;
  pageId?: string | null;
}): Promise<MetaConnectionRow | null> {
  const existing = await getMetaConnection();
  if (!existing) return null;
  return prisma.metaMarketingConnection.update({
    where: { id: existing.id },
    data: {
      adAccountId: input.adAccountId,
      pageId:
        input.pageId !== undefined ? input.pageId : existing.pageId,
      status: 'CONNECTED',
      lastError: null,
    },
  });
}

/**
 * Resolve a usable access token: DB connection, else META_ADS_ACCESS_TOKEN env.
 * Meta long-lived user tokens do not refresh automatically without re-auth;
 * near-expiry surfaces as a credential error so organizers reconnect.
 */
export async function resolveMetaAccessToken(
  env: MetaEnv = process.env
): Promise<
  | {
      ok: true;
      accessToken: string;
      source: 'db' | 'env';
      adAccountId: string | null;
      pageId: string | null;
    }
  | { ok: false; error: string; credentialError: true | false }
> {
  // Organizer toggle is authoritative when the settings row exists (#1219).
  // Off means the account is not used downstream — not merely hidden in UI.
  if (!(await isAdsChannelEnabledForSite('meta'))) {
    return {
      ok: false,
      error: channelDisabledMessage('meta'),
      credentialError: false,
    };
  }

  const row = await getMetaConnection();
  if (row?.accessToken && row.status === 'CONNECTED') {
    const expired =
      row.tokenExpiresAt && row.tokenExpiresAt.getTime() < Date.now() + 60_000;
    if (expired) {
      await prisma.metaMarketingConnection.update({
        where: { id: row.id },
        data: {
          status: 'ERROR',
          lastError:
            'Meta access token expired. Disconnect and reconnect OAuth.',
        },
      });
      return {
        ok: false,
        error:
          'Meta access token expired. Disconnect and reconnect OAuth (or set META_ADS_ACCESS_TOKEN).',
        credentialError: true,
      };
    }

    return {
      ok: true,
      accessToken: row.accessToken,
      source: 'db',
      adAccountId: row.adAccountId ?? getMetaAdAccountId(env),
      pageId: row.pageId ?? getMetaPageId(env),
    };
  }

  const envToken = getMetaEnvAccessToken(env);
  if (envToken) {
    return {
      ok: true,
      accessToken: envToken,
      source: 'env',
      adAccountId: getMetaAdAccountId(env),
      pageId: getMetaPageId(env),
    };
  }

  const config = getMetaAppConfig(env);
  if (!config.configured) {
    return {
      ok: false,
      error:
        config.missingEnv.length > 0
          ? `Meta Ads is not configured. Missing: ${config.missingEnv.join(', ')}`
          : 'Meta Ads is not configured.',
      credentialError: true,
    };
  }

  return {
    ok: false,
    error:
      'Meta Ads app is configured but not connected. Complete OAuth connect or set META_ADS_ACCESS_TOKEN.',
    credentialError: true,
  };
}

export async function getMetaConnectionState(
  env: MetaEnv = process.env
): Promise<AdChannelConnectionState> {
  const config = getMetaAppConfig(env);
  const row = await getMetaConnection().catch(() => null);
  const envToken = getMetaEnvAccessToken(env);

  if (!config.configured) {
    return {
      channel: 'meta',
      configured: false,
      connected: false,
      status: 'not_configured',
      statusDetail:
        config.missingEnv.length > 0
          ? `Missing env: ${config.missingEnv.join(', ')}. Set Meta Marketing OAuth app credentials (or META_ADS_ACCESS_TOKEN + META_ADS_AD_ACCOUNT_ID) in deployment.`
          : 'Meta Ads credentials are not configured.',
      missingEnv: config.missingEnv,
      accountLabel: null,
    };
  }

  if (row?.status === 'ERROR') {
    return {
      channel: 'meta',
      configured: true,
      connected: false,
      status: 'error',
      statusDetail:
        row.lastError ||
        'Meta connection is in an error state. Disconnect and reconnect.',
      accountLabel: row.adAccountId ? `Ad account ${row.adAccountId}` : null,
      missingEnv: [],
    };
  }

  if (row?.status === 'CONNECTED' && row.accessToken) {
    const pageNote = row.pageId
      ? `Page ${row.pageId}`
      : 'Set META_ADS_PAGE_ID (or reconnect) for link-ad creatives';
    return {
      channel: 'meta',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: row.adAccountId
        ? `Connected via OAuth. Ad account ${row.adAccountId}. ${pageNote}.`
        : `Connected via OAuth. Select an ad account to create campaigns. ${pageNote}.`,
      accountLabel: row.adAccountId
        ? `Ad account ${row.adAccountId}`
        : 'OAuth connected (no ad account)',
      missingEnv: [],
    };
  }

  if (envToken) {
    const adAccountId = getMetaAdAccountId(env);
    const pageId = getMetaPageId(env);
    const missing: string[] = [];
    if (!adAccountId) missing.push('META_ADS_AD_ACCOUNT_ID');
    if (!pageId) missing.push('META_ADS_PAGE_ID (for creatives)');
    return {
      channel: 'meta',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: adAccountId
        ? `Connected via META_ADS_ACCESS_TOKEN. Ad account ${adAccountId}.${pageId ? ` Page ${pageId}.` : ' Set META_ADS_PAGE_ID for link-ad creatives.'}`
        : 'META_ADS_ACCESS_TOKEN is set but META_ADS_AD_ACCOUNT_ID is missing.',
      accountLabel: adAccountId ? `Ad account ${adAccountId}` : null,
      missingEnv: missing,
    };
  }

  return {
    channel: 'meta',
    configured: true,
    connected: false,
    status: 'disconnected',
    statusDetail:
      'Meta Ads app credentials are present. Connect with OAuth to authorize Marketing API access.',
    accountLabel: null,
    missingEnv: [],
  };
}

export function toMetaCredentialError(err: unknown): {
  message: string;
  credentialError: boolean;
} {
  if (err instanceof MetaApiError) {
    return { message: err.message, credentialError: err.credentialError };
  }
  if (err instanceof Error) {
    return { message: err.message, credentialError: false };
  }
  return { message: 'Unknown Meta error', credentialError: false };
}
