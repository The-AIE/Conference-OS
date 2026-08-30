/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { speakerPressKitId } from '@/lib/media-resources';

const mocks = vi.hoisted(() => ({
  resolveAccess: vi.fn(),
  assembleKit: vi.fn(),
  recordActivity: vi.fn(),
}));

vi.mock('@/lib/media-resources-server', () => ({
  resolveMediaResourcesAccess: mocks.resolveAccess,
  assembleEventPressKit: mocks.assembleKit,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

const { GET } = await import(
  '@/app/api/events/[eventSlug]/media/resources/[accessToken]/download/route'
);

const TOKEN = 'clxxxxxxxxxxxxxxxxxxxxxx';
const SPEAKER_ID = speakerPressKitId('Grace Hopper');

const kit = {
  eventName: 'Test Conf',
  eventSlug: 'test-conf',
  datesLabel: null,
  timezone: 'America/New_York',
  venue: null,
  brand: {
    logoUrl: 'https://cdn.example/logo.png',
    bannerUrl: null,
    websiteUrl: null,
    xHandle: null,
    linkedinUrl: null,
    hashtag: null,
  },
  description: null,
  boilerplate: null,
  speakers: [
    {
      id: SPEAKER_ID,
      name: 'Grace Hopper',
      title: null,
      company: null,
      bio: null,
      photoUrl: 'https://cdn.example/grace.jpg',
      talks: [],
    },
  ],
  files: [
    {
      id: 'file_1',
      url: 'https://cdn.example/fact-sheet.pdf',
      filename: 'fact-sheet.pdf',
      kind: 'fact_sheet',
    },
  ],
};

function request(kind: string, id: string) {
  return new Request(
    `https://events.example/api/events/test-conf/media/resources/${TOKEN}/download?kind=${kind}&id=${id}`,
    { headers: { 'x-forwarded-for': '203.0.113.10' } }
  );
}

describe('GET media resources download (#793)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordActivity.mockResolvedValue({
      ok: true,
      id: 'act_1',
      created: true,
    });
    mocks.resolveAccess.mockResolvedValue({
      ok: true,
      registration: {
        id: 'media_1',
        eventId: 'evt_1',
        outlet: 'Analytical Engine Weekly',
        firstName: 'Ada',
        lastName: 'Lovelace',
      },
    });
    mocks.assembleKit.mockResolvedValue(kit);
  });

  it('records an activity row attributed to the outlet then redirects', async () => {
    const res = await GET(request('file', 'file_1'), {
      params: Promise.resolve({
        eventSlug: 'test-conf',
        accessToken: TOKEN,
      }),
    });

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      'https://cdn.example/fact-sheet.pdf'
    );
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.mediaAssetDownloaded,
        subject: { kind: 'media_application', id: 'media_1' },
        fields: expect.objectContaining({
          outlet: 'Analytical Engine Weekly',
          mediaRegistrationId: 'media_1',
          filename: 'fact-sheet.pdf',
          assetKind: 'file',
        }),
      })
    );
    expect(mocks.recordActivity.mock.calls[0][0].fields).not.toHaveProperty(
      'email'
    );
  });

  it('404s when the token is not approved', async () => {
    mocks.resolveAccess.mockResolvedValue({
      ok: false,
      reason: 'not_approved',
    });
    const res = await GET(request('file', 'file_1'), {
      params: Promise.resolve({
        eventSlug: 'test-conf',
        accessToken: TOKEN,
      }),
    });
    expect(res.status).toBe(404);
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('404s an unknown asset', async () => {
    const res = await GET(request('file', 'nope'), {
      params: Promise.resolve({
        eventSlug: 'test-conf',
        accessToken: TOKEN,
      }),
    });
    expect(res.status).toBe(404);
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });
});
