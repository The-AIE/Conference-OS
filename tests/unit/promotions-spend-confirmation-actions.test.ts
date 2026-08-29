/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindFirst: vi.fn(),
  adAssetSetFindFirst: vi.fn(),
  isAdsChannelEnabledForSite: vi.fn(),
  revalidatePath: vi.fn(),
  createMetaAdapter: vi.fn(),
  createLinkedInAdapter: vi.fn(),
  createGoogleAdsAdapter: vi.fn(),
  metaCampaignCreate: vi.fn(),
  linkedInCampaignCreate: vi.fn(),
  googleCampaignCreate: vi.fn(),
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

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: mocks.eventFindFirst },
    adAssetSet: { findFirst: mocks.adAssetSetFindFirst },
    metaAdCampaign: {
      create: mocks.metaCampaignCreate,
      findFirst: mocks.metaCampaignFindFirst,
      update: mocks.metaCampaignUpdate,
    },
    linkedInAdCampaign: {
      create: mocks.linkedInCampaignCreate,
      findFirst: mocks.linkedInCampaignFindFirst,
      update: mocks.linkedInCampaignUpdate,
    },
    googleAdsCampaign: {
      create: mocks.googleCampaignCreate,
      findFirst: mocks.googleCampaignFindFirst,
      update: mocks.googleCampaignUpdate,
    },
  },
}));

vi.mock('@/lib/site-integration-settings', () => ({
  isAdsChannelEnabledForSite: mocks.isAdsChannelEnabledForSite,
  setAdsChannelToggle: vi.fn(),
  resolveAdsChannelToggles: vi.fn(),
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
  updateGoogleAdsCampaignStatus,
  updateLinkedInCampaignStatus,
  updateMetaCampaignStatus,
} from '@/app/(admin)/organizer/events/[slug]/promotions/actions';

const LANDING =
  'https://example.test/events/all-things-ai/register?utm_source=meta&utm_medium=paid&utm_campaign=all-things-ai_early_bird';

function assetSetRow(channelHint: 'meta' | 'linkedin' | 'google') {
  return {
    id: 'set_1',
    eventId: 'evt_1',
    intent: 'early_bird',
    landingTarget: 'register',
    channelHint,
    createdAt: new Date('2026-08-01T00:00:00Z'),
    packageJson: {
      version: 1,
      kind: 'ad-asset-package',
      event: { id: 'evt_1', slug: 'all-things-ai', name: 'All Things AI' },
      intent: 'early_bird',
      landingTarget: 'register',
      channelHint,
      generatedAt: '2026-08-01T00:00:00.000Z',
      variants: [{ landingUrl: LANDING }],
    },
    variants: [],
    event: { id: 'evt_1', slug: 'all-things-ai', name: 'All Things AI' },
  };
}

function successfulCreate() {
  return vi.fn().mockResolvedValue({
    success: true,
    externalCampaignId: 'ext_1',
    externalCampaignGroupId: 'grp_1',
    landingUrls: [LANDING],
    creatives: [
      {
        variantIndex: 0,
        headline: 'Headline',
        landingUrl: LANDING,
        externalCreativeId: 'cr_1',
      },
    ],
  });
}

describe('paid campaign launch requires confirmedBudget (#1684)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.eventFindFirst.mockResolvedValue({
      id: 'evt_1',
      slug: 'all-things-ai',
    });
    mocks.isAdsChannelEnabledForSite.mockResolvedValue(true);
    mocks.metaCampaignCreate.mockResolvedValue({ id: 'row_meta' });
    mocks.linkedInCampaignCreate.mockResolvedValue({ id: 'row_li' });
    mocks.googleCampaignCreate.mockResolvedValue({ id: 'row_ga' });
  });

  describe('pushAssetSetToMeta', () => {
    it('rejects a missing confirmedBudget without calling the Meta client', async () => {
      const result = await pushAssetSetToMeta({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
      } as Parameters<typeof pushAssetSetToMeta>[0]);

      expect(result).toEqual({
        success: false,
        error:
          'Spend confirmation does not match the daily budget about to be submitted.',
        budgetMismatch: true,
      });
      expect(mocks.createMetaAdapter).not.toHaveBeenCalled();
      expect(mocks.metaCampaignCreate).not.toHaveBeenCalled();
      expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    });

    it('rejects a mismatched confirmedBudget without calling the Meta client', async () => {
      const result = await pushAssetSetToMeta({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        dailyBudgetAmount: '40.00',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(mocks.createMetaAdapter).not.toHaveBeenCalled();
      expect(mocks.metaCampaignCreate).not.toHaveBeenCalled();
      expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    });

    it('proceeds when confirmedBudget matches the budget about to be submitted', async () => {
      const createCampaignFromPackage = successfulCreate();
      mocks.createMetaAdapter.mockReturnValue({ createCampaignFromPackage });
      mocks.adAssetSetFindFirst.mockResolvedValue(assetSetRow('meta'));

      const result = await pushAssetSetToMeta({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        dailyBudgetAmount: '40.00',
        confirmedBudget: '40.00',
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(createCampaignFromPackage).toHaveBeenCalledWith(
        expect.objectContaining({ dailyBudgetAmount: '40.00' }),
      );
      expect(mocks.metaCampaignCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ dailyBudgetAmount: '40.00' }),
        }),
      );
      expect(result.campaignId).toBe('row_meta');
      expect(result.externalCampaignId).toBe('ext_1');
    });

    it('defaults the submitted budget to 25.00 when omitted and confirmedBudget matches', async () => {
      const createCampaignFromPackage = successfulCreate();
      mocks.createMetaAdapter.mockReturnValue({ createCampaignFromPackage });
      mocks.adAssetSetFindFirst.mockResolvedValue(assetSetRow('meta'));

      const result = await pushAssetSetToMeta({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(true);
      expect(createCampaignFromPackage).toHaveBeenCalledWith(
        expect.objectContaining({ dailyBudgetAmount: '25.00' }),
      );
    });
  });

  describe('pushAssetSetToLinkedIn', () => {
    it('rejects a missing confirmedBudget without calling the LinkedIn client', async () => {
      const result = await pushAssetSetToLinkedIn({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
      } as Parameters<typeof pushAssetSetToLinkedIn>[0]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(mocks.createLinkedInAdapter).not.toHaveBeenCalled();
      expect(mocks.linkedInCampaignCreate).not.toHaveBeenCalled();
      expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    });

    it('rejects a mismatched confirmedBudget without calling the LinkedIn client', async () => {
      const result = await pushAssetSetToLinkedIn({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        dailyBudgetAmount: '40.00',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(mocks.createLinkedInAdapter).not.toHaveBeenCalled();
      expect(mocks.linkedInCampaignCreate).not.toHaveBeenCalled();
    });

    it('proceeds when confirmedBudget matches the budget about to be submitted', async () => {
      const createCampaignFromPackage = successfulCreate();
      mocks.createLinkedInAdapter.mockReturnValue({
        createCampaignFromPackage,
      });
      mocks.adAssetSetFindFirst.mockResolvedValue(assetSetRow('linkedin'));

      const result = await pushAssetSetToLinkedIn({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        dailyBudgetAmount: '40.00',
        confirmedBudget: '40.00',
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(createCampaignFromPackage).toHaveBeenCalledWith(
        expect.objectContaining({ dailyBudgetAmount: '40.00' }),
      );
      expect(mocks.linkedInCampaignCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ dailyBudgetAmount: '40.00' }),
        }),
      );
      expect(result.campaignId).toBe('row_li');
    });
  });

  describe('pushAssetSetToGoogleAds', () => {
    it('rejects a missing confirmedBudget without calling the Google Ads client', async () => {
      const result = await pushAssetSetToGoogleAds({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
      } as Parameters<typeof pushAssetSetToGoogleAds>[0]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(mocks.createGoogleAdsAdapter).not.toHaveBeenCalled();
      expect(mocks.googleCampaignCreate).not.toHaveBeenCalled();
      expect(mocks.adAssetSetFindFirst).not.toHaveBeenCalled();
    });

    it('rejects a mismatched confirmedBudget without calling the Google Ads client', async () => {
      const result = await pushAssetSetToGoogleAds({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        dailyBudgetAmount: '40.00',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(mocks.createGoogleAdsAdapter).not.toHaveBeenCalled();
      expect(mocks.googleCampaignCreate).not.toHaveBeenCalled();
    });

    it('proceeds when confirmedBudget matches the budget about to be submitted', async () => {
      const createCampaignFromPackage = successfulCreate();
      mocks.createGoogleAdsAdapter.mockReturnValue({
        createCampaignFromPackage,
      });
      mocks.adAssetSetFindFirst.mockResolvedValue(assetSetRow('google'));

      const result = await pushAssetSetToGoogleAds({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        assetSetId: 'set_1',
        dailyBudgetAmount: '40.00',
        confirmedBudget: '40.00',
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(createCampaignFromPackage).toHaveBeenCalledWith(
        expect.objectContaining({ dailyBudgetAmount: '40.00' }),
      );
      expect(mocks.googleCampaignCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ dailyBudgetAmount: '40.00' }),
        }),
      );
      expect(result.campaignId).toBe('row_ga');
      expect(result.externalAdGroupId).toBe('grp_1');
    });
  });

  describe('updateMetaCampaignStatus activation requires confirmedBudget', () => {
    it('rejects activating with a missing confirmedBudget without calling the Meta client', async () => {
      mocks.metaCampaignFindFirst.mockResolvedValue({
        id: 'row_meta',
        metaCampaignId: 'ext_meta_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi.fn();
      mocks.createMetaAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateMetaCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_meta',
        status: 'ACTIVE',
      });

      expect(result).toEqual({
        success: false,
        error: 'Spend confirmation does not match the campaign daily budget.',
        budgetMismatch: true,
      });
      expect(updateCampaignStatus).not.toHaveBeenCalled();
      expect(mocks.metaCampaignUpdate).not.toHaveBeenCalled();
    });

    it('rejects activating with a mismatched confirmedBudget without calling the Meta client', async () => {
      mocks.metaCampaignFindFirst.mockResolvedValue({
        id: 'row_meta',
        metaCampaignId: 'ext_meta_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi.fn();
      mocks.createMetaAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateMetaCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_meta',
        status: 'ACTIVE',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(updateCampaignStatus).not.toHaveBeenCalled();
    });

    it('activates when confirmedBudget matches the campaign daily budget', async () => {
      mocks.metaCampaignFindFirst.mockResolvedValue({
        id: 'row_meta',
        metaCampaignId: 'ext_meta_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi
        .fn()
        .mockResolvedValue({ success: true });
      mocks.createMetaAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateMetaCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_meta',
        status: 'ACTIVE',
        confirmedBudget: '40.00',
      });

      expect(result).toEqual({ success: true, status: 'ACTIVE' });
      expect(updateCampaignStatus).toHaveBeenCalledWith({
        externalCampaignId: 'ext_meta_1',
        status: 'ACTIVE',
      });
    });

    it('does not require confirmedBudget when pausing (no spend started)', async () => {
      mocks.metaCampaignFindFirst.mockResolvedValue({
        id: 'row_meta',
        metaCampaignId: 'ext_meta_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi
        .fn()
        .mockResolvedValue({ success: true });
      mocks.createMetaAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateMetaCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_meta',
        status: 'PAUSED',
      });

      expect(result).toEqual({ success: true, status: 'PAUSED' });
      expect(updateCampaignStatus).toHaveBeenCalledWith({
        externalCampaignId: 'ext_meta_1',
        status: 'PAUSED',
      });
    });
  });

  describe('updateLinkedInCampaignStatus activation requires confirmedBudget', () => {
    it('rejects activating with a mismatched confirmedBudget without calling the LinkedIn client', async () => {
      mocks.linkedInCampaignFindFirst.mockResolvedValue({
        id: 'row_li',
        linkedInCampaignId: 'ext_li_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi.fn();
      mocks.createLinkedInAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateLinkedInCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_li',
        status: 'ACTIVE',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(updateCampaignStatus).not.toHaveBeenCalled();
    });

    it('activates when confirmedBudget matches the campaign daily budget', async () => {
      mocks.linkedInCampaignFindFirst.mockResolvedValue({
        id: 'row_li',
        linkedInCampaignId: 'ext_li_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi
        .fn()
        .mockResolvedValue({ success: true });
      mocks.createLinkedInAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateLinkedInCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_li',
        status: 'ACTIVE',
        confirmedBudget: '40.00',
      });

      expect(result).toEqual({ success: true, status: 'ACTIVE' });
      expect(updateCampaignStatus).toHaveBeenCalledWith({
        externalCampaignId: 'ext_li_1',
        status: 'ACTIVE',
      });
    });
  });

  describe('updateGoogleAdsCampaignStatus activation requires confirmedBudget', () => {
    it('rejects activating with a mismatched confirmedBudget without calling the Google Ads client', async () => {
      mocks.googleCampaignFindFirst.mockResolvedValue({
        id: 'row_ga',
        googleCampaignId: 'ext_ga_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi.fn();
      mocks.createGoogleAdsAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateGoogleAdsCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_ga',
        status: 'ACTIVE',
        confirmedBudget: '25.00',
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.budgetMismatch).toBe(true);
      expect(updateCampaignStatus).not.toHaveBeenCalled();
    });

    it('activates when confirmedBudget matches the campaign daily budget', async () => {
      mocks.googleCampaignFindFirst.mockResolvedValue({
        id: 'row_ga',
        googleCampaignId: 'ext_ga_1',
        dailyBudgetAmount: '40.00',
      });
      const updateCampaignStatus = vi
        .fn()
        .mockResolvedValue({ success: true });
      mocks.createGoogleAdsAdapter.mockReturnValue({ updateCampaignStatus });

      const result = await updateGoogleAdsCampaignStatus({
        eventId: 'evt_1',
        slug: 'all-things-ai',
        campaignId: 'row_ga',
        status: 'ACTIVE',
        confirmedBudget: '40.00',
      });

      expect(result).toEqual({ success: true, status: 'ACTIVE' });
      expect(updateCampaignStatus).toHaveBeenCalledWith({
        externalCampaignId: 'ext_ga_1',
        status: 'ACTIVE',
      });
    });
  });
});
