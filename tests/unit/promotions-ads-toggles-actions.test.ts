/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  eventFindFirst: vi.fn(),
  adAssetSetFindFirst: vi.fn(),
  isAdsChannelEnabledForSite: vi.fn(),
  setAdsChannelToggle: vi.fn(),
  resolveAdsChannelToggles: vi.fn(),
  revalidatePath: vi.fn(),
  createMetaAdapter: vi.fn(),
  createLinkedInAdapter: vi.fn(),
  createGoogleAdsAdapter: vi.fn(),
  metaCampaignFindFirst: vi.fn(),
  metaCampaignUpdate: vi.fn(),
  linkedInCampaignFindFirst: vi.fn(),
  linkedInCampaignUpdate: vi.fn(),
  googleCampaignFindFirst: vi.fn(),
  googleCampaignUpdate: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: mocks.eventFindFirst },
    adAssetSet: { findFirst: mocks.adAssetSetFindFirst },
    metaAdCampaign: {
      create: vi.fn(),
      findFirst: mocks.metaCampaignFindFirst,
      update: mocks.metaCampaignUpdate,
    },
    linkedInAdCampaign: {
      create: vi.fn(),
      findFirst: mocks.linkedInCampaignFindFirst,
      update: mocks.linkedInCampaignUpdate,
    },
    googleAdsCampaign: {
      create: vi.fn(),
      findFirst: mocks.googleCampaignFindFirst,
      update: mocks.googleCampaignUpdate,
    },
  },
}));

vi.mock('@/lib/site-integration-settings', () => ({
  isAdsChannelEnabledForSite: mocks.isAdsChannelEnabledForSite,
  setAdsChannelToggle: mocks.setAdsChannelToggle,
  resolveAdsChannelToggles: mocks.resolveAdsChannelToggles,
  AdsChannelToggleEspConflictError: class AdsChannelToggleEspConflictError extends Error {
    groups: unknown[];
    constructor(groups: unknown[] = []) {
      super(
        'Cannot save ad channel toggles yet: this site still has divergent event-level ESP settings. Resolve site ESP settings first so the live integration is not replaced by an empty row.',
      );
      this.name = 'AdsChannelToggleEspConflictError';
      this.groups = groups;
    }
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/promotions/channels/meta/adapter', () => ({
  createMetaAdapter: mocks.createMetaAdapter,
}));

vi.mock('@/lib/promotions/channels/linkedin/adapter', () => ({
  createLinkedInAdapter: mocks.createLinkedInAdapter,
}));

vi.mock('@/lib/promotions/channels/google/adapter', () => ({
  createGoogleAdsAdapter: mocks.createGoogleAdsAdapter,
}));

vi.mock('@/lib/promotions/channels/meta/connection', () => ({
  getMetaConnectionState: vi.fn(),
}));

vi.mock('@/lib/promotions/channels/linkedin/connection', () => ({
  getLinkedInConnectionState: vi.fn(),
}));

vi.mock('@/lib/promotions/channels/google/connection', () => ({
  getGoogleAdsConnectionState: vi.fn(),
}));

vi.mock('@/lib/promotions/attribution-server', () => ({
  computePaidPromoRoi: vi.fn(),
  upsertSpendSnapshots: vi.fn(),
}));

vi.mock('@/lib/promotions/spend', () => ({
  fetchAllChannelPerformance: vi.fn(),
}));

import {
  pushAssetSetToGoogleAds,
  pushAssetSetToLinkedIn,
  pushAssetSetToMeta,
  setPromotionAdsChannelToggle,
  testGoogleAdsConnection,
  testLinkedInAdsConnection,
  testMetaAdsConnection,
  updateGoogleAdsCampaignStatus,
  updateLinkedInCampaignStatus,
  updateMetaCampaignStatus,
} from '@/app/(admin)/organizer/events/[slug]/promotions/actions';
import { AdsChannelToggleEspConflictError } from '@/lib/site-integration-settings';

describe('promotions ads channel toggle actions (#1219)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.eventFindFirst.mockResolvedValue({
      id: 'evt_1',
      slug: 'example-conf',
    });
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(true);
    mocks.setAdsChannelToggle.mockResolvedValue({
      metaAdsEnabled: false,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    });
  });

  it('rejects a caller without admin access before writing toggles', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await setPromotionAdsChannelToggle({
      eventId: 'evt_1',
      slug: 'example-conf',
      channel: 'meta',
      enabled: false,
    });
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'evt_1',
    });
    expect(mocks.setAdsChannelToggle).not.toHaveBeenCalled();
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
  });

  it('rejects when the event id/slug pair is not accessible and queries with both constraints', async () => {
    mocks.eventFindFirst.mockResolvedValue(null);
    const result = await setPromotionAdsChannelToggle({
      eventId: 'evt_other',
      slug: 'someone-elses-event',
      channel: 'meta',
      enabled: false,
    });
    expect(result).toEqual({ success: false, error: 'Event not found.' });
    expect(mocks.setAdsChannelToggle).not.toHaveBeenCalled();
    // Guard would be useless if the action only looked up by id or only by slug.
    expect(mocks.eventFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'evt_other', slug: 'someone-elses-event' },
      }),
    );
  });

  it('persists a toggle and returns only non-secret toggle fields', async () => {
    const result = await setPromotionAdsChannelToggle({
      eventId: 'evt_1',
      slug: 'example-conf',
      channel: 'meta',
      enabled: false,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'evt_1',
    });
    expect(mocks.setAdsChannelToggle).toHaveBeenCalledWith('meta', false);
    expect(result.toggles).toEqual({
      metaAdsEnabled: false,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/token|secret|accessToken|act_/i);
    expect(serialized).not.toContain('META_ADS');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/example-conf/promotions',
    );
  });

  it('surfaces ESP divergence conflicts instead of writing a blank site row', async () => {
    mocks.setAdsChannelToggle.mockRejectedValue(
      new AdsChannelToggleEspConflictError([]),
    );
    const result = await setPromotionAdsChannelToggle({
      eventId: 'evt_1',
      slug: 'example-conf',
      channel: 'meta',
      enabled: false,
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/divergent event-level ESP/i);
  });

  it('rejects an unknown channel id', async () => {
    const result = await setPromotionAdsChannelToggle({
      eventId: 'evt_1',
      slug: 'example-conf',
      channel: 'tiktok',
      enabled: true,
    });
    expect(result).toEqual({ success: false, error: 'Invalid ad channel.' });
    expect(mocks.setAdsChannelToggle).not.toHaveBeenCalled();
  });

  it('blocks push to Meta when the organizer toggle is off (downstream gate)', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);
    mocks.adAssetSetFindFirst.mockResolvedValue({ id: 'set_1' });

    const result = await pushAssetSetToMeta({
      eventId: 'evt_1',
      slug: 'example-conf',
      assetSetId: 'set_1',
      confirmedBudget: '25.00',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/turned off/i);
    expect(mocks.createMetaAdapter).not.toHaveBeenCalled();
    expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('meta');
  });

  it('blocks push to LinkedIn when the organizer toggle is off', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);

    const result = await pushAssetSetToLinkedIn({
      eventId: 'evt_1',
      slug: 'example-conf',
      assetSetId: 'set_1',
      confirmedBudget: '25.00',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/LinkedIn Ads is turned off/i);
    expect(mocks.createLinkedInAdapter).not.toHaveBeenCalled();
    expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('linkedin');
  });

  it('blocks push to Google Ads when the organizer toggle is off', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);

    const result = await pushAssetSetToGoogleAds({
      eventId: 'evt_1',
      slug: 'example-conf',
      assetSetId: 'set_1',
      confirmedBudget: '25.00',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/Google Ads is turned off/i);
    expect(mocks.createGoogleAdsAdapter).not.toHaveBeenCalled();
    expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('google');
  });

  it('blocks push when the caller cannot access the event', async () => {
    mocks.eventFindFirst.mockResolvedValue(null);
    const result = await pushAssetSetToMeta({
      eventId: 'evt_x',
      slug: 'nope',
      assetSetId: 'set_1',
      confirmedBudget: '25.00',
    });
    expect(result).toEqual({ success: false, error: 'Event not found.' });
    expect(mocks.isAdsChannelEnabledForSite).not.toHaveBeenCalled();
    expect(mocks.createMetaAdapter).not.toHaveBeenCalled();
  });
});

describe('campaign status management gated when channel OFF (#1219)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);
    mocks.metaCampaignFindFirst.mockResolvedValue({
      id: 'mc_1',
      metaCampaignId: 'ext_meta_1',
      status: 'PAUSED',
    });
    mocks.linkedInCampaignFindFirst.mockResolvedValue({
      id: 'lc_1',
      linkedInCampaignId: 'ext_li_1',
      status: 'PAUSED',
    });
    mocks.googleCampaignFindFirst.mockResolvedValue({
      id: 'gc_1',
      googleCampaignId: 'ext_ga_1',
      status: 'PAUSED',
    });
  });

  it('refuses Meta status updates and does not mutate local campaign rows', async () => {
    const result = await updateMetaCampaignStatus({
      eventId: 'evt_1',
      slug: 'example-conf',
      campaignId: 'mc_1',
      status: 'ACTIVE',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'evt_1',
    });
    expect(result.error).toMatch(/Meta Ads is turned off/i);
    expect(mocks.createMetaAdapter).not.toHaveBeenCalled();
    expect(mocks.metaCampaignFindFirst).not.toHaveBeenCalled();
    expect(mocks.metaCampaignUpdate).not.toHaveBeenCalled();
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('meta');
  });

  it('refuses LinkedIn status updates and does not mutate local campaign rows', async () => {
    const result = await updateLinkedInCampaignStatus({
      eventId: 'evt_1',
      slug: 'example-conf',
      campaignId: 'lc_1',
      status: 'ACTIVE',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/LinkedIn Ads is turned off/i);
    expect(mocks.createLinkedInAdapter).not.toHaveBeenCalled();
    expect(mocks.linkedInCampaignFindFirst).not.toHaveBeenCalled();
    expect(mocks.linkedInCampaignUpdate).not.toHaveBeenCalled();
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('linkedin');
  });

  it('refuses Google status updates and does not mutate local campaign rows', async () => {
    const result = await updateGoogleAdsCampaignStatus({
      eventId: 'evt_1',
      slug: 'example-conf',
      campaignId: 'gc_1',
      status: 'ACTIVE',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/Google Ads is turned off/i);
    expect(mocks.createGoogleAdsAdapter).not.toHaveBeenCalled();
    expect(mocks.googleCampaignFindFirst).not.toHaveBeenCalled();
    expect(mocks.googleCampaignUpdate).not.toHaveBeenCalled();
    expect(mocks.isAdsChannelEnabledForSite).toHaveBeenCalledWith('google');
  });
});

describe('test-connection client serialization masks account ids (#1219)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(true);
  });

  it('masks full Meta ad-account ids in test-connection detail', async () => {
    mocks.createMetaAdapter.mockReturnValue({
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        detail:
          'Ad account: act_998877665544 · Currency: USD · Page 123456789 ready for creatives.',
      }),
    });

    const result = await testMetaAdsConnection();
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.detail).toBeDefined();
    expect(result.detail).not.toContain('998877665544');
    expect(result.detail).not.toMatch(/act_9988/);
    expect(JSON.stringify(result)).not.toContain('998877665544');
  });

  it('blocks Meta test-connection when the channel is OFF', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);
    const result = await testMetaAdsConnection();
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/turned off/i);
    expect(mocks.createMetaAdapter).not.toHaveBeenCalled();
  });

  it('blocks LinkedIn test-connection when the channel is OFF', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);
    const result = await testLinkedInAdsConnection();
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/turned off/i);
    expect(mocks.createLinkedInAdapter).not.toHaveBeenCalled();
  });

  it('blocks Google test-connection when the channel is OFF', async () => {
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(false);
    const result = await testGoogleAdsConnection();
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/turned off/i);
    expect(mocks.createGoogleAdsAdapter).not.toHaveBeenCalled();
  });
});
