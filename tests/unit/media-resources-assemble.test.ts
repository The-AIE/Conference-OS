/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));

import { assembleEventPressKit } from '@/lib/media-resources-server';

describe('assembleEventPressKit (#793)', () => {
  beforeEach(() => {
    mocks.eventFindUnique.mockReset();
  });

  it('queries only isPublished sessions so unpublished speakers cannot leak', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    await assembleEventPressKit('evt_1');
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'evt_1' },
        select: expect.objectContaining({
          sessions: expect.objectContaining({
            where: expect.objectContaining({ isPublished: true }),
          }),
        }),
      })
    );
  });

  it('drops an unpublished speaker that is absent from the published query result', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_1',
      name: 'Test Conf',
      slug: 'test-conf',
      description: null,
      pressKitBoilerplate: null,
      startDate: new Date('2026-10-12T00:00:00Z'),
      endDate: new Date('2026-10-14T23:59:59Z'),
      timezone: 'America/New_York',
      scheduleStatus: 'PUBLISHED',
      logoUrl: null,
      bannerUrl: null,
      websiteUrl: null,
      xHandle: null,
      linkedinUrl: null,
      hashtag: null,
      venue: null,
      mediaResourceFiles: [],
      sessions: [
        {
          id: 'sess_pub',
          title: 'Keynote',
          sessionType: 'KEYNOTE',
          startTime: new Date('2026-10-12T14:00:00Z'),
          endTime: new Date('2026-10-12T15:00:00Z'),
          speakerName: 'Grace Hopper',
          speakerTitle: null,
          speakerCompany: null,
          speakerBio: null,
          speakerPhoto: null,
          speakers: [],
        },
      ],
    });

    const kit = await assembleEventPressKit('evt_1');
    expect(kit?.speakers.map((s) => s.name)).toEqual(['Grace Hopper']);
    expect(kit?.speakers.map((s) => s.name)).not.toContain('Unpublished Person');
  });
});
