/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  cfpFindFirst: vi.fn(),
  cfpUpdateMany: vi.fn(),
  roomFindFirst: vi.fn(),
  sessionFindMany: vi.fn(),
  sessionCreate: vi.fn(),
  sessionFindUniqueOrThrow: vi.fn(),
  sessionSpeakerCreateMany: vi.fn(),
  auditCreate: vi.fn(),
}));

const transactionClient = {
  cfpSubmission: { findFirst: mocks.cfpFindFirst, updateMany: mocks.cfpUpdateMany },
  room: { findFirst: mocks.roomFindFirst },
  session: {
    findMany: mocks.sessionFindMany,
    create: mocks.sessionCreate,
    findUniqueOrThrow: mocks.sessionFindUniqueOrThrow,
  },
  sessionSpeaker: { createMany: mocks.sessionSpeakerCreateMany },
  track: { findFirst: vi.fn() },
  auditLog: { create: mocks.auditCreate },
};

vi.mock('@/lib/db', () => ({
  prisma: { $transaction: mocks.transaction },
}));

import { scheduleAcceptedTalk } from '@/lib/schedule-service';

const placement = {
  eventId: 'event-1',
  submissionId: 'submission-1',
  roomId: 'room-1',
  startTime: new Date('2027-04-08T14:00:00.000Z'),
};

function submission(coPresentersJson: string | null) {
  return {
    id: 'submission-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    talkTitle: 'Analytical engines',
    talkAbstract: 'A practical history',
    talkFormat: 'SESSION',
    jobTitle: 'Mathematician',
    organization: 'Analytical Engines',
    bio: 'Speaker bio',
    photoUrl: 'https://example.com/ada.jpg',
    xHandle: null,
    linkedinUrl: 'https://www.linkedin.com/in/ada',
    trackPreference: null,
    coPresentersJson,
  };
}

describe('scheduling an accepted co-presented talk (#723)', () => {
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
    mocks.sessionCreate.mockResolvedValue({ id: 'session-1' });
    mocks.cfpUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sessionFindUniqueOrThrow.mockResolvedValue({ id: 'session-1' });
  });

  it('puts the submitter first and every co-presenter after, in the order submitted', async () => {
    mocks.cfpFindFirst.mockResolvedValue(
      submission(
        JSON.stringify([
          { name: 'Grace Hopper', jobTitle: 'Rear Admiral', organization: 'US Navy', linkedinUrl: 'https://www.linkedin.com/in/grace' },
          { name: 'Katherine Johnson' },
        ])
      )
    );

    await scheduleAcceptedTalk(placement, 'admin-1');

    expect(mocks.sessionSpeakerCreateMany).toHaveBeenCalledTimes(1);
    expect(mocks.sessionSpeakerCreateMany.mock.calls[0][0].data).toEqual([
      {
        sessionId: 'session-1',
        name: 'Ada Lovelace',
        title: 'Mathematician',
        company: 'Analytical Engines',
        imageUrl: 'https://example.com/ada.jpg',
        linkedinUrl: 'https://www.linkedin.com/in/ada',
        bio: 'Speaker bio',
        displayOrder: 0,
      },
      {
        sessionId: 'session-1',
        name: 'Grace Hopper',
        title: 'Rear Admiral',
        company: 'US Navy',
        linkedinUrl: 'https://www.linkedin.com/in/grace',
        displayOrder: 1,
      },
      {
        sessionId: 'session-1',
        name: 'Katherine Johnson',
        title: null,
        company: null,
        linkedinUrl: null,
        displayOrder: 2,
      },
    ]);
    expect(mocks.auditCreate.mock.calls[0][0].data.diff).toMatchObject({ coPresenterCount: 2 });
  });

  it('writes no lineup rows for a solo proposal', async () => {
    mocks.cfpFindFirst.mockResolvedValue(submission(null));

    await scheduleAcceptedTalk(placement, 'admin-1');

    expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sessionSpeakerCreateMany).not.toHaveBeenCalled();
  });

  it('refuses to copy an unsafe co-presenter URL into the session', async () => {
    mocks.cfpFindFirst.mockResolvedValue(
      submission(JSON.stringify([{ name: 'Grace Hopper', linkedinUrl: 'javascript:alert(1)' }]))
    );

    await expect(scheduleAcceptedTalk(placement, 'admin-1')).rejects.toMatchObject({
      name: 'ScheduleMutationError',
      code: 'INVALID_PLACEMENT',
    });
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionSpeakerCreateMany).not.toHaveBeenCalled();
  });
});
