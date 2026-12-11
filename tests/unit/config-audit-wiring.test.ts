/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { RoomType } from '@prisma/client';
import { join } from 'node:path';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventCreate: vi.fn(),
  eventFindUnique: vi.fn(),
  venueFindUnique: vi.fn(),
  virtualSessionFindUnique: vi.fn(),
  virtualSessionUpdate: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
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
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      create: mocks.eventCreate,
      findUnique: mocks.eventFindUnique,
    },
    venue: {
      findUnique: mocks.venueFindUnique,
    },
    virtualSession: {
      findUnique: mocks.virtualSessionFindUnique,
      update: mocks.virtualSessionUpdate,
    },
  },
}));

import { createEvent } from '@/app/(admin)/organizer/events/new/actions';
import { updateVirtualSession } from '@/app/(admin)/organizer/events/[slug]/virtual/actions';

describe('createEvent config wiring (#277)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.venueFindUnique.mockResolvedValue({ id: 'venue-1' });
    mocks.eventCreate.mockResolvedValue({ id: 'event-1' });
  });

  it('persists eventFormat and venueId from the create form', async () => {
    const result = await createEvent({
      name: 'Example Conf 2028',
      slug: 'example-conf-2028',
      startDate: new Date('2028-04-01T12:00:00.000Z'),
      endDate: new Date('2028-04-02T20:00:00.000Z'),
      status: 'DRAFT',
      eventFormat: 'HYBRID',
      venueId: 'venue-1',
    });

    expect(result).toEqual({ success: true, eventId: 'event-1' });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.eventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventFormat: 'HYBRID',
        venueId: 'venue-1',
        timezone: 'America/New_York',
        scheduleStatus: 'DRAFT',
      }),
    });
  });

  it('defaults eventFormat to IN_PERSON when omitted', async () => {
    await createEvent({
      name: 'Local Meetup',
      slug: 'local-meetup',
      startDate: new Date('2028-05-01T12:00:00.000Z'),
      endDate: new Date('2028-05-01T16:00:00.000Z'),
      status: 'DRAFT',
    });

    expect(mocks.eventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventFormat: 'IN_PERSON',
        venueId: null,
      }),
    });
  });

  it('rejects an unknown venueId before create', async () => {
    mocks.venueFindUnique.mockResolvedValue(null);

    const result = await createEvent({
      name: 'Bad Venue',
      slug: 'bad-venue',
      startDate: new Date('2028-05-01T12:00:00.000Z'),
      endDate: new Date('2028-05-01T16:00:00.000Z'),
      status: 'DRAFT',
      venueId: 'missing-venue',
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/venue/i);
    expect(mocks.eventCreate).not.toHaveBeenCalled();
  });

  it('does not create an event when the site gate denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));

    const result = await createEvent({
      name: 'Example Conf 2028',
      slug: 'example-conf-2028',
      startDate: new Date('2028-04-01T12:00:00.000Z'),
      endDate: new Date('2028-04-02T20:00:00.000Z'),
      status: 'DRAFT',
    });

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.eventCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.venueFindUnique).not.toHaveBeenCalled();
  });
});

describe('updateVirtualSession wiring (#277)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.virtualSessionFindUnique.mockResolvedValue({ id: 'virtual-1' });
    mocks.virtualSessionUpdate.mockResolvedValue({ id: 'virtual-1' });
  });

  it('persists edited join/host/provider fields', async () => {
    const result = await updateVirtualSession('virtual-1', {
      provider: 'ZOOM',
      joinUrl: 'https://zoom.example/j/123',
      hostUrl: 'https://zoom.example/s/123',
      registrationUrl: null,
      streamKey: null,
      streamUrl: null,
      youtubeVideoId: null,
      youtubeStreamKey: null,
      recordingUrl: 'https://recordings.example/v1',
    });

    expect(result.success).toBe(true);
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.virtualSessionUpdate).toHaveBeenCalledWith({
      where: { id: 'virtual-1' },
      data: expect.objectContaining({
        provider: 'ZOOM',
        joinUrl: 'https://zoom.example/j/123',
        hostUrl: 'https://zoom.example/s/123',
        recordingUrl: 'https://recordings.example/v1',
      }),
      include: expect.any(Object),
    });
  });

  it('does not read or write when requireSiteAdmin denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      updateVirtualSession('virtual-1', {
        provider: 'ZOOM',
        joinUrl: 'https://zoom.example/j/123',
      }),
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.virtualSessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionUpdate).not.toHaveBeenCalled();
  });
});

describe('RoomType options match schema (#277)', () => {
  it('room form offers only Prisma RoomType values', () => {
    const roomForm = readFileSync(
      join(
        process.cwd(),
        'src/app/(admin)/organizer/venues/room-form.tsx'
      ),
      'utf8'
    );
    const schema = readFileSync(
      join(process.cwd(), 'prisma/schema.prisma'),
      'utf8'
    );

    const enumMatch = schema.match(/enum RoomType \{([^}]+)\}/);
    expect(enumMatch).toBeTruthy();
    const schemaTypes = (enumMatch?.[1] ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('//'));

    expect(Object.values(RoomType).sort()).toEqual(schemaTypes.sort());
    expect(roomForm).toContain('const ROOM_TYPES = Object.values(RoomType);');

    // Historical invalid options that must not reappear
    for (const invalid of ['CONFERENCE', 'LOUNGE', 'DINING', 'OTHER']) {
      expect(roomForm).not.toContain(`'${invalid}'`);
    }
  });
});
