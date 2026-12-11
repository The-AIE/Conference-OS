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

  const conflicts = [
    { kind: 'co-presenter versus primary', proposed: 'Grace Hopper', primary: 'Grace Hopper', stored: 'Katherine Johnson', name: 'Grace Hopper' },
    { kind: 'primary versus co-presenter', proposed: 'Grace Hopper', primary: 'Katherine Johnson', stored: 'Ada Lovelace', name: 'Ada Lovelace' },
    { kind: 'co-presenter versus co-presenter', proposed: 'Grace Hopper', primary: 'Katherine Johnson', stored: 'Grace Hopper', name: 'Grace Hopper' },
    { kind: 'normalized co-presenter versus primary', proposed: '  gRaCe\t Hopper  ', primary: 'GRACE  HOPPER', stored: 'Katherine Johnson', name: 'gRaCe\t Hopper' },
    { kind: 'primary versus normalized co-presenter', proposed: 'Grace Hopper', primary: 'Katherine Johnson', stored: '  ADA\n LOVELACE  ', name: 'Ada Lovelace' },
    { kind: 'normalized co-presenter versus co-presenter', proposed: '  gRaCe\n Hopper  ', primary: 'Katherine Johnson', stored: ' GRACE\t HOPPER ', name: 'gRaCe\n Hopper' },
  ];

  function existingSession(primary: string | null, stored: string, start = '14:00', end = '15:00') {
    const row = {
      id: 'existing-session', title: 'Existing talk', roomId: 'other-room',
      startTime: new Date(`2027-04-08T${start}:00.000Z`),
      endTime: new Date(`2027-04-08T${end}:00.000Z`),
      speakerName: primary, sessionType: 'TALK', capacityOverride: null,
    };
    // Model Prisma's projection: removing the relation select must lose the
    // stored lineup and fail the behavior tests, not leave an overfull mock.
    mocks.sessionFindMany.mockImplementation(async ({ select }) => [{
      ...row,
      ...(select.speakers ? { speakers: [{ name: 'Unrelated Presenter' }, { name: stored }] } : {}),
    }]);
  }

  it.each(conflicts)('blocks $kind before any schedule write', async ({ proposed, primary, stored, name }) => {
    mocks.cfpFindFirst.mockResolvedValue(submission(JSON.stringify([
      { name: 'Unscheduled Colleague' }, { name: proposed },
    ])));
    existingSession(primary, stored);

    const outcome = await scheduleAcceptedTalk(placement, 'admin-1').catch(error => error);

    expect.soft(mocks.sessionCreate).not.toHaveBeenCalled();
    expect.soft(mocks.sessionSpeakerCreateMany).not.toHaveBeenCalled();
    expect.soft(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect.soft(mocks.auditCreate).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      name: 'ScheduleMutationError', code: 'INVALID_PLACEMENT',
      message: `${name} is already scheduled for "Existing talk" in this time slot.`,
    });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'Serializable' }));
    expect(mocks.sessionFindMany.mock.calls[0][0].where).toEqual({ eventId: placement.eventId, id: { not: 'cfp:submission-1' } });
  });

  it('checks a stored lineup even when its session has no primary name', async () => {
    mocks.cfpFindFirst.mockResolvedValue(submission(null));
    existingSession(null, 'Ada Lovelace');
    await expect(scheduleAcceptedTalk(placement, 'admin-1')).rejects.toMatchObject({ code: 'INVALID_PLACEMENT' });
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'adjacent before', start: '13:15', end: '14:00', stored: 'Grace Hopper' },
    { kind: 'adjacent after', start: '14:45', end: '15:30', stored: 'Grace Hopper' },
    { kind: 'disjoint', start: '16:00', end: '16:45', stored: 'Grace Hopper' },
    { kind: 'distinct people', start: '14:00', end: '15:00', stored: 'Grace Murray Hopper' },
  ])('allows $kind without false presenter conflicts', async ({ start, end, stored }) => {
    mocks.cfpFindFirst.mockResolvedValue(submission(JSON.stringify([{ name: 'Grace Hopper' }])));
    existingSession('Katherine Johnson', stored, start, end);

    const result = await scheduleAcceptedTalk(placement, 'admin-1');

    expect(result).toEqual({ session: { id: 'session-1' }, warnings: [] });
    expect(mocks.sessionCreate.mock.calls[0][0].data).toMatchObject({
      speakerName: 'Ada Lovelace', startTime: placement.startTime,
      endTime: new Date('2027-04-08T14:45:00.000Z'),
    });
    expect(mocks.sessionSpeakerCreateMany.mock.calls[0][0].data.map((person: { name: string }) => person.name)).toEqual(['Ada Lovelace', 'Grace Hopper']);
    expect(mocks.cfpUpdateMany.mock.calls[0][0].data).toEqual({ sessionId: 'session-1' });
  });
});
