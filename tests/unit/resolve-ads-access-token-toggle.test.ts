/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isAdsChannelEnabledForSite: vi.fn(),
}));

vi.mock('@/lib/site-integration-settings', () => ({
  isAdsChannelEnabledForSite: mocks.isAdsChannelEnabledForSite,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    metaMarketingConnection: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    linkedInMarketingConnection: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    googleAdsConnection: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
  },
}));

vi.mock('@/lib/field-encryption', () => ({
  FIELD_AAD: {
    META_ACCESS_TOKEN: 'meta',
    LINKEDIN_ACCESS_TOKEN: 'linkedin',
    GOOGLE_ADS_ACCESS_TOKEN: 'google',
  },
  openField: (v: string | null) => v,
  sealField: (v: string | null) => v,
}));

import { resolveMetaAccessToken } from '@/lib/promotions/channels/meta/connection';
import { resolveLinkedInAccessToken } from '@/lib/promotions/channels/linkedin/connection';
import { resolveGoogleAdsAccessToken } from '@/lib/promotions/channels/google/connection';

describe('resolve*AccessToken toggle gate (#1219)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses Meta credentials when Meta is toggled off', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);

    const result = await resolveMetaAccessToken({
      META_ADS_ACCESS_TOKEN: 'EAABsupersecret',
      META_ADS_AD_ACCOUNT_ID: 'act_999988887777',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/turned off/i);
    expect(result.credentialError).toBe(false);
    expect(JSON.stringify(result)).not.toContain('EAABsupersecret');
    expect(JSON.stringify(result)).not.toContain('999988887777');
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('meta');
  });

  it('refuses LinkedIn credentials when LinkedIn is toggled off', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);

    const result = await resolveLinkedInAccessToken({
      LINKEDIN_ACCESS_TOKEN: 'li-secret-token-value',
      LINKEDIN_AD_ACCOUNT_ID: '424242424242',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/LinkedIn Ads is turned off/i);
    expect(result.credentialError).toBe(false);
    expect(JSON.stringify(result)).not.toContain('li-secret-token-value');
    expect(JSON.stringify(result)).not.toContain('424242424242');
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('linkedin');
  });

  it('refuses Google Ads credentials when Google is toggled off', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);

    const result = await resolveGoogleAdsAccessToken({
      GOOGLE_ADS_ACCESS_TOKEN: 'ya29.google-secret',
      GOOGLE_ADS_CUSTOMER_ID: '1234567890',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/Google Ads is turned off/i);
    expect(result.credentialError).toBe(false);
    expect(JSON.stringify(result)).not.toContain('ya29.google-secret');
    expect(JSON.stringify(result)).not.toContain('1234567890');
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('google');
  });

  it('uses Meta env credentials when the toggle is on and no DB connection', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(true);
    const { prisma } = await import('@/lib/db');
    vi.mocked(prisma.metaMarketingConnection.findFirst).mockResolvedValue(
      null as never,
    );

    const result = await resolveMetaAccessToken({
      META_ADS_ACCESS_TOKEN: 'EAABonly-in-server',
      META_ADS_AD_ACCOUNT_ID: 'act_111122223333',
      META_ADS_PAGE_ID: 'page_1',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toBe('env');
    expect(result.adAccountId).toBe('act_111122223333');
  });
});
