/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Proves first toggle write preserves legacy event-level ESP instead of
 * creating a blank SiteIntegrationSettings row that would become
 * authoritative for resolveEspBinding.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  eventFindMany: vi.fn(),
  sealSiteWebinarApiKey: vi.fn((v: string | null) =>
    v ? `sealed:${v}` : null,
  ),
  openSiteWebinarApiKey: vi.fn(),
  webinarApiKeyStatus: vi.fn(() => ({
    configured: false,
    last4: null,
  })),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    siteIntegrationSettings: {
      findFirst: mocks.findFirst,
      create: mocks.create,
      update: mocks.update,
    },
    event: {
      findMany: mocks.eventFindMany,
    },
  },
}));

vi.mock('@/lib/site-integration-settings-encryption', () => ({
  sealSiteWebinarApiKey: mocks.sealSiteWebinarApiKey,
  openSiteWebinarApiKey: mocks.openSiteWebinarApiKey,
  webinarApiKeyStatus: mocks.webinarApiKeyStatus,
}));

import {
  AdsChannelToggleEspConflictError,
  upsertAdsChannelToggles,
} from '@/lib/site-integration-settings';

describe('upsertAdsChannelToggles ESP preservation (#1219 fix round)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.webinarApiKeyStatus.mockReturnValue({
      configured: false,
      last4: null,
    });
  });

  it('backfills unanimous legacy ESP into the new row on first toggle', async () => {
    // 1st findFirst: no site row yet
    // ensureSiteIntegrationSettings: 2nd findFirst (still none), then events
    // seed create, then 3rd findFirst after probe returns seeded row, then update
    const seededRow = {
      id: 'sis_seeded',
      espEnabled: true,
      espProvider: 'BEEHIIV' as const,
      espListId: 'pub_live_list',
      webinarApiKey: 'sealed:wk_live',
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };
    const updatedRow = {
      ...seededRow,
      metaAdsEnabled: false,
      updatedAt: new Date('2026-08-09'),
    };

    mocks.findFirst
      .mockResolvedValueOnce(null) // upsertAdsChannelToggles initial
      .mockResolvedValueOnce(null) // ensureSiteIntegrationSettings probe
      .mockResolvedValueOnce(null) // seedSiteIntegrationSettingsFromGroup race check
      .mockResolvedValueOnce(seededRow); // re-read after seed for toggle update
    mocks.eventFindMany.mockResolvedValue([
      {
        id: 'evt_1',
        slug: 'atai',
        name: 'ATAI',
        espEnabled: true,
        espProvider: 'BEEHIIV',
        espListId: 'pub_live_list',
        webinarApiKey: 'wk_live',
      },
      {
        id: 'evt_2',
        slug: 'other',
        name: 'Other',
        espEnabled: true,
        espProvider: 'BEEHIIV',
        espListId: 'pub_live_list',
        webinarApiKey: 'wk_live',
      },
    ]);
    mocks.create.mockResolvedValue(seededRow);
    mocks.update.mockResolvedValue(updatedRow);

    const toggles = await upsertAdsChannelToggles({ metaAdsEnabled: false });

    expect(toggles.metaAdsEnabled).toBe(false);
    // Seed create must carry the legacy ESP binding — never blank.
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          espEnabled: true,
          espProvider: 'BEEHIIV',
          espListId: 'pub_live_list',
          webinarApiKey: 'sealed:wk_live',
        }),
      }),
    );
    // Toggle is applied as an update on the seeded row (not a blank create).
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sis_seeded' },
        data: expect.objectContaining({ metaAdsEnabled: false }),
      }),
    );
    // Must not have created a blank ESP-disabled row for the toggle itself.
    const blankCreates = mocks.create.mock.calls.filter((call) => {
      const data = call[0]?.data as { espEnabled?: boolean; espListId?: string | null };
      return data?.espEnabled === false && data?.espListId == null;
    });
    expect(blankCreates).toHaveLength(0);
  });

  it('fails closed when legacy event ESP configs diverge (no blank row)', async () => {
    mocks.findFirst
      .mockResolvedValueOnce(null) // upsert initial
      .mockResolvedValueOnce(null); // ensure probe
    mocks.eventFindMany.mockResolvedValue([
      {
        id: 'evt_a',
        slug: 'a',
        name: 'A',
        espEnabled: true,
        espProvider: 'BEEHIIV',
        espListId: 'list_a',
        webinarApiKey: null,
      },
      {
        id: 'evt_b',
        slug: 'b',
        name: 'B',
        espEnabled: true,
        espProvider: 'MAILCHIMP',
        espListId: 'list_b',
        webinarApiKey: null,
      },
    ]);

    await expect(
      upsertAdsChannelToggles({ metaAdsEnabled: false }),
    ).rejects.toBeInstanceOf(AdsChannelToggleEspConflictError);

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('may create a blank-ESP row only when no legacy event ESP exists', async () => {
    mocks.findFirst
      .mockResolvedValueOnce(null) // upsert initial
      .mockResolvedValueOnce(null) // ensure probe
      .mockResolvedValueOnce(null); // re-read after empty probe
    mocks.eventFindMany.mockResolvedValue([
      {
        id: 'evt_empty',
        slug: 'empty',
        name: 'Empty',
        espEnabled: false,
        espProvider: null,
        espListId: null,
        webinarApiKey: null,
      },
    ]);
    const created = {
      id: 'sis_new',
      espEnabled: false,
      espProvider: null,
      espListId: null,
      webinarApiKey: null,
      metaAdsEnabled: false,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mocks.create.mockResolvedValue(created);

    const toggles = await upsertAdsChannelToggles({ metaAdsEnabled: false });
    expect(toggles.metaAdsEnabled).toBe(false);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          espEnabled: false,
          espProvider: null,
          espListId: null,
          metaAdsEnabled: false,
        }),
      }),
    );
  });

  it('updates only toggle columns when a site row already exists', async () => {
    const existing = {
      id: 'sis_existing',
      espEnabled: true,
      espProvider: 'BEEHIIV' as const,
      espListId: 'keep_me',
      webinarApiKey: 'sealed:keep',
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mocks.findFirst.mockResolvedValue(existing);
    mocks.update.mockResolvedValue({
      ...existing,
      linkedInAdsEnabled: false,
    });

    const toggles = await upsertAdsChannelToggles({
      linkedInAdsEnabled: false,
    });
    expect(toggles.linkedInAdsEnabled).toBe(false);
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sis_existing' },
        data: { linkedInAdsEnabled: false },
      }),
    );
  });
});
