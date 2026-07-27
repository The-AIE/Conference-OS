/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sessionFindMany: vi.fn(),
  roomFindFirst: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    session: { findMany: mocks.sessionFindMany },
    room: { findFirst: mocks.roomFindFirst },
    $transaction: mocks.transaction,
  },
}));

import {
  assertSessionRoomPlacement,
  ScheduleMutationError,
} from '@/lib/schedule-service';

const existing = {
  id: 'session-existing',
  title: 'Opening Keynote',
  roomId: 'room-main',
  startTime: new Date('2027-04-08T14:00:00.000Z'),
  endTime: new Date('2027-04-08T15:00:00.000Z'),
  speakerName: 'Ada Lovelace',
  sessionType: 'KEYNOTE' as const,
  capacityOverride: null,
};

const mainRoom = {
  id: 'room-main',
  name: 'Main Hall',
  capacity: 200,
  roomType: 'MAIN_STAGE' as const,
};

describe('assertSessionRoomPlacement hard overlaps (#743)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionFindMany.mockResolvedValue([existing]);
    mocks.roomFindFirst.mockResolvedValue(mainRoom);
  });

  it('rejects create/update when the room is already booked', async () => {
    await expect(
      assertSessionRoomPlacement({
        eventId: 'event-1',
        candidateId: 'new:session',
        roomId: 'room-main',
        startTime: new Date('2027-04-08T14:30:00.000Z'),
        endTime: new Date('2027-04-08T15:30:00.000Z'),
        speakerName: 'Grace Hopper',
        sessionType: 'TALK',
        title: 'Conflicting talk',
      })
    ).rejects.toMatchObject({
      name: 'ScheduleMutationError',
      code: 'INVALID_PLACEMENT',
      message: 'Main Hall is already booked for "Opening Keynote" in this time slot.',
    });
  });

  it('rejects when the same speaker is double-booked in another room', async () => {
    mocks.roomFindFirst.mockResolvedValue({
      id: 'room-breakout',
      name: 'Breakout A',
      capacity: 40,
      roomType: 'WORKSHOP',
    });

    await expect(
      assertSessionRoomPlacement({
        eventId: 'event-1',
        candidateId: 'new:session',
        roomId: 'room-breakout',
        startTime: new Date('2027-04-08T14:15:00.000Z'),
        endTime: new Date('2027-04-08T14:45:00.000Z'),
        speakerName: 'Ada Lovelace',
        sessionType: 'TALK',
        title: 'Second stage',
      })
    ).rejects.toMatchObject({
      name: 'ScheduleMutationError',
      code: 'INVALID_PLACEMENT',
      message:
        'Ada Lovelace is already scheduled for "Opening Keynote" in this time slot.',
    });
  });

  it('rejects speaker overlap even when the candidate has no room', async () => {
    await expect(
      assertSessionRoomPlacement({
        eventId: 'event-1',
        candidateId: 'new:session',
        roomId: null,
        startTime: new Date('2027-04-08T14:00:00.000Z'),
        endTime: new Date('2027-04-08T14:30:00.000Z'),
        speakerName: '  ada lovelace ',
        sessionType: 'TALK',
        title: 'Unassigned double-book',
      })
    ).rejects.toBeInstanceOf(ScheduleMutationError);

    expect(mocks.roomFindFirst).not.toHaveBeenCalled();
    expect(mocks.sessionFindMany).toHaveBeenCalled();
  });

  it('allows back-to-back (adjacent) room and speaker bookings', async () => {
    const warnings = await assertSessionRoomPlacement({
      eventId: 'event-1',
      candidateId: 'new:session',
      roomId: 'room-main',
      startTime: new Date('2027-04-08T15:00:00.000Z'),
      endTime: new Date('2027-04-08T16:00:00.000Z'),
      speakerName: 'Ada Lovelace',
      sessionType: 'KEYNOTE',
      title: 'Next hour',
    });

    expect(warnings).toEqual([]);
  });

  it('allows concurrent sessions with different rooms and speakers', async () => {
    mocks.roomFindFirst.mockResolvedValue({
      id: 'room-breakout',
      name: 'Breakout A',
      capacity: 40,
      roomType: 'WORKSHOP',
    });

    const warnings = await assertSessionRoomPlacement({
      eventId: 'event-1',
      candidateId: 'new:session',
      roomId: 'room-breakout',
      startTime: new Date('2027-04-08T14:00:00.000Z'),
      endTime: new Date('2027-04-08T15:00:00.000Z'),
      speakerName: 'Grace Hopper',
      sessionType: 'TALK',
      title: 'Parallel track',
    });

    expect(warnings).toEqual([]);
  });

  it('excludes the candidate session id when checking conflicts on update', async () => {
    mocks.sessionFindMany.mockResolvedValue([]);
    // placementContext uses findMany with id: { not: candidateId }
    const warnings = await assertSessionRoomPlacement({
      eventId: 'event-1',
      candidateId: existing.id,
      roomId: 'room-main',
      startTime: existing.startTime,
      endTime: existing.endTime,
      speakerName: existing.speakerName,
      sessionType: existing.sessionType,
      title: existing.title,
    });

    expect(warnings).toEqual([]);
    expect(mocks.sessionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: 'event-1',
          id: { not: existing.id },
        }),
      })
    );
  });
});
