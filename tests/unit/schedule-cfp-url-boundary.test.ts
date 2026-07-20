/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  cfpFindFirst: vi.fn(),
  roomFindFirst: vi.fn(),
  sessionFindMany: vi.fn(),
  sessionCreate: vi.fn(),
}));

const transactionClient = {
  cfpSubmission: {
    findFirst: mocks.cfpFindFirst,
    updateMany: vi.fn(),
  },
  room: { findFirst: mocks.roomFindFirst },
  session: {
    findMany: mocks.sessionFindMany,
    create: mocks.sessionCreate,
    findUniqueOrThrow: vi.fn(),
  },
  track: { findFirst: vi.fn() },
  auditLog: { create: vi.fn() },
};

vi.mock('@/lib/db', () => ({
  prisma: { $transaction: mocks.transaction },
}));

import { scheduleAcceptedTalk } from '@/lib/schedule-service';

describe('accepted CFP session URL boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation((operation) => operation(transactionClient));
    mocks.roomFindFirst.mockResolvedValue({
      id: 'room-1',
      name: 'Main stage',
      capacity: 500,
      roomType: 'KEYNOTE',
    });
    mocks.sessionFindMany.mockResolvedValue([]);
    mocks.cfpFindFirst.mockResolvedValue({
      id: 'submission-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical engines',
      talkAbstract: 'A practical history',
      talkFormat: 'SESSION',
      jobTitle: null,
      organization: null,
      bio: 'Speaker bio',
      photoUrl: 'javascript:alert(1)',
      xHandle: null,
      linkedinUrl: 'https://linkedin.example/ada',
      trackPreference: null,
    });
  });

  it('does not copy an unsafe legacy CFP URL into a new session', async () => {
    await expect(
      scheduleAcceptedTalk(
        {
          eventId: 'event-1',
          submissionId: 'submission-1',
          roomId: 'room-1',
          startTime: new Date('2027-04-08T14:00:00.000Z'),
        },
        'admin-1'
      )
    ).rejects.toMatchObject({
      name: 'ScheduleMutationError',
      code: 'INVALID_PLACEMENT',
    });
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });
});
