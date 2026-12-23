/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lockSessionForSpeakerLinkSql } from '@/lib/speaker-account-link';
import { loadSpeakerInvitation, respondToSpeakerInvitation } from '@/lib/speaker-response';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(async () => 0),
  speakerComm: { findUnique: vi.fn() },
  cfpSubmission: { updateMany: vi.fn(), findFirst: vi.fn() },
  cfpSubmissionNote: { create: vi.fn() },
  session: { findFirst: vi.fn(), updateMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({
  prisma: { ...db, $transaction: (callback: (tx: typeof db) => unknown) => callback(db) },
}));

const actor = {
  id: 'speaker', verifiedEmails: ['a@example.org'], email: 'a@example.org', role: 'attendee',
  firstName: 'A', lastName: null, imageUrl: null,
};
const record = {
  eventId: 'e', recipientEmail: actor.email, sentAt: new Date(), commType: 'CFP_ACCEPTED', status: 'SENT',
    cfpSubmission: {
    id: 'talk', email: actor.email, clerkUserId: actor.id, status: 'ACCEPTED', eventId: 'e',
    sessionId: null, talkTitle: 'Talk talk',
    event: { demoMode: false, startDate: new Date('2099-01-01') },
    updatedAt: new Date(),
    firstName: 'A', lastName: 'Speaker', coPresentersJson: null,
  },
};

type Row = { id: string; name: string; clerkUserId: string | null };
const row = (clerkUserId: string | null, name = 'A Speaker', id = 'row-' + (clerkUserId ?? 'unlinked')): Row =>
  ({ id, name, clerkUserId });
/** Session state returned by the locked recheck and the unpublish read. */
const sessionState = (
  speakers: Row[],
  speakerClerkUserId: string | null = null,
  speakerName: string | null = 'A Speaker',
) => {
  const session = { id: 'sess', eventId: 'e', title: 'Talk talk', speakerName, speakerClerkUserId, speakers };
  return {
    id: 'sess', eventId: 'e', title: 'Talk talk', clerkUserId: actor.id, sessionId: 'sess', speakerName, speakerClerkUserId, speakers,
    firstName: 'A', lastName: 'Speaker', talkTitle: 'Talk talk', coPresentersJson: null, session,
    event: { startDate: new Date('2099-01-01') },
  };
};

describe('talk-specific speaker responses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.speakerComm.findUnique.mockResolvedValue(record);
    db.cfpSubmission.updateMany.mockResolvedValue({count:1});
    db.cfpSubmission.findFirst.mockResolvedValue({
      eventId: 'e', clerkUserId: actor.id,
      firstName: 'A', lastName: 'Speaker', coPresentersJson: null, sessionId: null, session: null, event: { startDate: new Date('2099-01-01') },
    });
  });
  it('opening the link makes no change', async () => {
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({available:true});
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
  });
  it.each([['accept','CONFIRMED'],['decline','WITHDRAWN']])('records an explicit %s',async (answer,status) => {
    await respondToSpeakerInvitation('talk',actor,answer);
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledWith({
      where:expect.objectContaining({id:'talk',status:'ACCEPTED',clerkUserId:actor.id}),
      data:{status,clerkUserId:actor.id},
    });
    expect(db.cfpSubmissionNote.create).toHaveBeenCalledWith({
      data:expect.objectContaining({stage:status,authorClerkId:actor.id}),
    });
  });
  it('refuses the wrong actor, a different talk, an expired invitation and stale submissions',async () => {
    await respondToSpeakerInvitation('talk',{...actor,id:'other'},'accept');
    await respondToSpeakerInvitation('other',actor,'accept');
    db.speakerComm.findUnique.mockResolvedValueOnce({...record,sentAt:new Date(0)});
    await respondToSpeakerInvitation('talk',actor,'accept');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    db.cfpSubmission.updateMany.mockResolvedValueOnce({count:0});
    await respondToSpeakerInvitation('talk',actor,'accept');
    expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
  });
});

describe('declining removes the linked session from publication (#113 review)', () => {
  const linked = (speakers: (string | null)[]) => ({
    ...record,
    cfpSubmission: {
      ...record.cfpSubmission,
      sessionId: 'sess',
      session: sessionState(speakers.map((clerkUserId, i) => row(clerkUserId, clerkUserId === actor.id || clerkUserId === null ? 'A Speaker' : 'Co Presenter', 'row-' + i))).session,
    },
  });
  beforeEach(() => {
    vi.clearAllMocks();
    db.$queryRaw.mockResolvedValue([{ id: 'sess' }]);
    db.cfpSubmission.updateMany.mockResolvedValue({ count: 1 });
    db.session.updateMany.mockResolvedValue({ count: 1 });
    db.cfpSubmission.findFirst.mockResolvedValue(sessionState([row(actor.id)], actor.id));
    db.session.findFirst.mockResolvedValue(sessionState([row(actor.id)], actor.id));
  });

  it('unpublishes a published single-speaker session in the decline transaction', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    db.session.findFirst.mockResolvedValue({
      eventId: 'e', speakerName: 'A Speaker', speakerClerkUserId: actor.id, speakers: [{ clerkUserId: actor.id }],
    });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'WITHDRAWN', clerkUserId: actor.id } }));
    expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.session.findFirst.mock.invocationCallOrder[0]);
    expect(db.session.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'sess', eventId: 'e' } }));
    expect(db.session.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'sess',
        eventId: 'e',
        isPublished: true,
        OR: [{ speakerClerkUserId: null }, { speakerClerkUserId: actor.id }],
        speakers: { none: {
          id: { notIn: [] },
          OR: [{ clerkUserId: null }, { clerkUserId: { not: actor.id } }],
        } },
      },
      data: { isPublished: false },
    });
    expect(db.cfpSubmissionNote.create).toHaveBeenCalledTimes(1);
  });

  it('unpublishes when the session has no speaker rows and no other primary account', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([]));
    db.cfpSubmission.findFirst.mockResolvedValue(sessionState([]));
    db.session.findFirst.mockResolvedValue(sessionState([]));
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
    expect(db.session.updateMany).toHaveBeenCalledTimes(1);
  });

  it('refuses the decline when a co-presenter is added after the invitation was loaded', async () => {
    // Loaded state shows only this presenter, but a co-presenter row exists by the time of the write.
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    db.cfpSubmission.findFirst.mockResolvedValue(
      sessionState([row(actor.id), row('co-presenter', 'Co Presenter')], actor.id),
    );
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('keeps the session published when an unlinked co-presenter row or another primary account remains', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    db.cfpSubmission.findFirst.mockResolvedValue(
      sessionState([row(actor.id), row(null, 'Co Presenter', 'row-co')]),
    );
    await respondToSpeakerInvitation('talk', actor, 'decline');
    db.cfpSubmission.findFirst.mockResolvedValue(sessionState([row(actor.id)], 'other-primary'));
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('refuses the decline outright when the loaded session already lists another presenter', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id, 'co-presenter']));
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('never touches publication on accept, a stale decline, or a submission without a session', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    await respondToSpeakerInvitation('talk', actor, 'accept');
    db.cfpSubmission.updateMany.mockResolvedValueOnce({ count: 0 });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmissionNote.create).toHaveBeenCalledTimes(1);
    db.speakerComm.findUnique.mockResolvedValue(record);
    db.cfpSubmission.findFirst.mockResolvedValue({
      eventId: 'e', clerkUserId: actor.id,
      firstName: 'A', lastName: 'Speaker', coPresentersJson: null, sessionId: null, session: null, event: { startDate: new Date('2099-01-01') },
    });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    // Accepting locks the session to recheck presenters, but never unpublishes.
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });
});

describe('presenter eligibility review fixes (#825)', () => {
  const withTalk = (extra: Record<string, unknown>, session: { id?: string } | null) => ({
    ...record,
    cfpSubmission: {
      ...record.cfpSubmission,
      ...extra,
      sessionId: session?.id ?? null,
      session,
    },
  });
  const current = (session: ReturnType<typeof sessionState> | null, extra: Record<string, unknown> = {}) =>
    session
      ? { ...session, ...extra }
      : { eventId: 'e', clerkUserId: actor.id, firstName: 'A', lastName: 'Speaker', coPresentersJson: null, sessionId: null, session: null, event: { startDate: new Date('2099-01-01') }, ...extra };

  beforeEach(() => {
    vi.clearAllMocks();
    db.$queryRaw.mockResolvedValue([{ id: 'sess' }]);
    db.cfpSubmission.updateMany.mockResolvedValue({ count: 1 });
    db.session.updateMany.mockResolvedValue({ count: 1 });
  });

  it('lets the verified speaker respond when their own solo speaker row is still unlinked', async () => {
    const own = sessionState([row(null, 'A Speaker', 'row-own')]);
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, own.session));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
  });

  it('unpublishes a declined solo session whose own speaker row is still unlinked', async () => {
    const own = sessionState([row(null, 'a  SPEAKER', 'row-own')]);
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, own.session));
    db.cfpSubmission.findFirst.mockResolvedValue(own);
    db.session.findFirst.mockResolvedValue(own);
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledTimes(1);
    expect(db.session.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        speakers: { none: {
          id: { notIn: ['row-own'] },
          OR: [{ clerkUserId: null }, { clerkUserId: { not: actor.id } }],
        } },
      }),
    }));
  });

  it.each([
    ['names a different person', sessionState([row(null, 'Other Person', 'row-x')])],
    ['sits beside a co-presenter row', sessionState([row(null, 'A Speaker', 'row-own'), row(null, 'Co Presenter', 'row-co')])],
  ])('treats an unlinked speaker row that %s as another presenter', async (_label, state) => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, state.session));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
  });

  it.each([
    ['is shown under a different primary name', sessionState([row(null, 'A Speaker', 'row-own')], null, 'Other Person')],
  ])('treats an unlinked speaker row that %s as another presenter', async (_label, state) => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, state.session));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
  });

  it.each(['accept', 'decline'])('refuses %s when the session primary account is another presenter and there are no speaker rows', async answer => {
    const other = sessionState([], 'other-primary');
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, other.session));
    db.cfpSubmission.findFirst.mockResolvedValue(other);
    db.session.findFirst.mockResolvedValue(other);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
    await respondToSpeakerInvitation('talk', actor, answer);
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('keeps availability when the primary account is unset or the actor', async () => {
    for (const primary of [null, actor.id]) {
      db.speakerComm.findUnique.mockResolvedValue(withTalk({}, sessionState([], primary).session));
      expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
    }
  });

  it.each(['accept', 'decline'])('refuses %s when the proposal names co-presenters before scheduling', async answer => {
    const coPresentersJson = JSON.stringify([{ name: 'Co Presenter' }]);
    db.speakerComm.findUnique.mockResolvedValue(withTalk({ coPresentersJson }, null));
    db.cfpSubmission.findFirst.mockResolvedValue(current(null, { coPresentersJson }));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
    await respondToSpeakerInvitation('talk', actor, answer);
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a proposal whose stored co-presenter list cannot be read', async () => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({ coPresentersJson: '{bad' }, null));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
  });

  it.each(['accept', 'decline'])('refuses %s when another presenter is added after the invitation was loaded', async answer => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, sessionState([row(actor.id)], actor.id).session));
    db.cfpSubmission.findFirst.mockResolvedValue(
      sessionState([row(actor.id), row('co-presenter', 'Co Presenter')], actor.id),
    );
    await respondToSpeakerInvitation('talk', actor, answer);
    expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.cfpSubmission.findFirst.mock.invocationCallOrder[1]);
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
  });

  it('refuses the response when a session is linked between the lock and the recheck', async () => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, null));
    db.cfpSubmission.findFirst
      .mockResolvedValueOnce(current(null))
      .mockResolvedValueOnce(sessionState([row(actor.id)], actor.id));
    await respondToSpeakerInvitation('talk', actor, 'accept');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
  });

  it('rechecks the deadline after waiting for the session lock', async () => {
    vi.useFakeTimers();
    try {
      const sentAt = new Date('2027-03-01T00:00:00Z');
      vi.setSystemTime(new Date(sentAt.getTime() + 7 * 86_400_000 - 1000));
      db.speakerComm.findUnique.mockResolvedValue({
        ...withTalk({}, sessionState([row(actor.id)], actor.id).session), sentAt,
      });
      db.cfpSubmission.findFirst.mockResolvedValue(sessionState([row(actor.id)], actor.id));
      db.$queryRaw.mockImplementation(async () => {
        vi.setSystemTime(new Date(sentAt.getTime() + 7 * 86_400_000 + 1000));
        return [{ id: 'sess' }];
      });
      await respondToSpeakerInvitation('talk', actor, 'accept');
      expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
      expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['a non-empty array whose entries fail the schema', JSON.stringify([{ fullName: 'Co Presenter' }])],
    ['a non-empty array of plain strings', JSON.stringify(['Co Presenter'])],
    ['an array over the co-presenter limit', JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ name: 'Co ' + i })))],
  ])('treats a stored co-presenter list that is %s as having other presenters', async (_label, coPresentersJson) => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({ coPresentersJson }, null));
    db.cfpSubmission.findFirst.mockResolvedValue(current(null, { coPresentersJson }));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
    await respondToSpeakerInvitation('talk', actor, 'accept');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
  });

  it('keeps a stored empty co-presenter list solo', async () => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({ coPresentersJson: '[]' }, null));
    db.cfpSubmission.findFirst.mockResolvedValue(current(null, { coPresentersJson: '[]' }));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
    await respondToSpeakerInvitation('talk', actor, 'accept');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an empty name', '[{"name":""}]'],
    ['a non-string job title', '[{"name":"Ada Lovelace","jobTitle":1}]'],
    ['a null entry', '[null]'],
  ])('refuses a response when stored co-presenters are %s', async (_label, coPresentersJson) => {
    const linked = sessionState([row(actor.id)], actor.id);
    db.speakerComm.findUnique.mockResolvedValue(withTalk({ coPresentersJson }, linked.session));
    db.cfpSubmission.findFirst.mockResolvedValue({ ...linked, coPresentersJson });
    db.session.findFirst.mockResolvedValue(linked);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
    await respondToSpeakerInvitation('talk', actor, 'accept');
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it.each(['accept', 'decline'])('refuses %s when the lock wait reaches the loaded event start', async answer => {
    vi.useFakeTimers();
    try {
      const startDate = new Date('2027-06-01T00:00:00Z');
      const sentAt = new Date(startDate.getTime() - 86_400_000);
      vi.setSystemTime(new Date(startDate.getTime() - 1000));
      db.speakerComm.findUnique.mockResolvedValue({
        ...record,
        sentAt,
        cfpSubmission: {
          ...record.cfpSubmission,
          event: { demoMode: false, startDate },
          session: sessionState([row(actor.id)], actor.id).session,
        },
      });
      db.cfpSubmission.findFirst.mockResolvedValue(sessionState([row(actor.id)], actor.id));
      db.$queryRaw.mockImplementation(async () => {
        vi.setSystemTime(startDate);
        return [{ id: 'sess' }];
      });
      expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
      await respondToSpeakerInvitation('talk', actor, answer);
      expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
      expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
      expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a decline when the displayed primary name was replaced and no speaker rows exist', async () => {
    const replaced = sessionState([], null, 'Replacement Person');
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, replaced.session));
    db.cfpSubmission.findFirst.mockResolvedValue(replaced);
    db.session.findFirst.mockResolvedValue(replaced);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('does not unpublish when the primary name is replaced after the invitation was loaded', async () => {
    const original = sessionState([], null, 'A Speaker');
    const replaced = sessionState([], null, 'Replacement Person');
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, original.session));
    db.cfpSubmission.findFirst.mockResolvedValue(replaced);
    db.session.findFirst.mockResolvedValue(replaced);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it.each([null, ''])('keeps a blank primary name (%j) with no speaker rows on the solo path', async speakerName => {
    const blank = sessionState([], null, speakerName);
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, blank.session));
    db.cfpSubmission.findFirst.mockResolvedValue(blank);
    db.session.findFirst.mockResolvedValue(blank);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledTimes(1);
    expect(db.cfpSubmissionNote.create).toHaveBeenCalledTimes(1);
    expect(db.session.updateMany).toHaveBeenCalledTimes(1);
  });

  it.each(['accept', 'decline'])('refuses %s when the event starts while waiting for the session lock', async answer => {
    vi.useFakeTimers();
    try {
      const startDate = new Date('2027-03-05T00:00:00Z');
      vi.setSystemTime(new Date(startDate.getTime() - 1000));
      db.speakerComm.findUnique.mockResolvedValue({
        ...record, sentAt: new Date(startDate.getTime() - 86_400_000),
        cfpSubmission: {
          ...record.cfpSubmission,
          event: { demoMode: false, startDate },
          session: sessionState([row(actor.id)], actor.id).session,
        },
      });
      db.cfpSubmission.findFirst.mockImplementation(async () => {
        vi.setSystemTime(new Date(startDate.getTime() + 1000));
        return { ...sessionState([row(actor.id)], actor.id), event: { startDate } };
      });
      expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
      await respondToSpeakerInvitation('talk', actor, answer);
      expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
      expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
      expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['accept', 'an earlier start the checked time has already reached', { startDate: new Date('2027-05-01T00:00:00.000Z') } as { startDate: Date } | null],
    ['decline', 'an earlier start the checked time has already reached', { startDate: new Date('2027-05-01T00:00:00.000Z') } as { startDate: Date } | null],
    ['accept', 'a missing event', null],
    ['decline', 'a missing event', null],
  ])('refuses %s when the post-lock read returns %s', async (answer, _label, freshEvent) => {
    vi.useFakeTimers();
    try {
      const loadedStart = new Date('2027-06-01T00:00:00.000Z');
      vi.setSystemTime(new Date('2027-05-01T00:00:00.000Z'));
      db.speakerComm.findUnique.mockResolvedValue({
        ...record,
        sentAt: new Date('2027-04-30T00:00:00.000Z'),
        cfpSubmission: {
          ...record.cfpSubmission,
          event: { demoMode: false, startDate: loadedStart },
          session: sessionState([row(actor.id)], actor.id).session,
        },
      });
      db.cfpSubmission.findFirst.mockImplementation(async (args: { select?: { sessionId?: boolean; firstName?: boolean; event?: unknown } }) => {
        const select = args?.select;
        // Lock read may stay sessionId-only. Its date, if selected, stays the
        // loaded future start, so only the post-lock read can supply the fresh value.
        if (select?.sessionId === true && select.firstName !== true) {
          return { sessionId: 'sess', event: { startDate: loadedStart } };
        }
        return {
          ...sessionState([row(actor.id)], actor.id),
          event: select?.event ? freshEvent : { startDate: loadedStart },
        };
      });
      expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
      await respondToSpeakerInvitation('talk', actor, answer);
      expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
      expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
      expect(db.cfpSubmissionNote.create).not.toHaveBeenCalled();
      expect(db.session.updateMany).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['no other speaker row', []],
    ['one speaker row linked to the actor', [row(actor.id)]],
  ])('lets the linked speaker accept when the display name was renamed and there is %s', async (_label, speakers) => {
    const renamed = sessionState(speakers, actor.id, 'Replacement Person');
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, renamed.session));
    db.cfpSubmission.findFirst.mockResolvedValue(renamed);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
    await respondToSpeakerInvitation('talk', actor, 'accept');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledTimes(1);
    expect(db.cfpSubmissionNote.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the primary account is a different person', sessionState([row('other-account', 'Replacement Person')], 'other-account', 'Replacement Person')],
    ['a speaker row is linked to a different account', sessionState([row('other-account', 'Replacement Person')], actor.id, 'Replacement Person')],
  ])('stays unavailable when the primary name was renamed and %s', async (_label, state) => {
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, state.session));
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
  });

  it('refuses a response when the linked session belongs to another event', async () => {
    const foreign = sessionState([row(actor.id)], actor.id);
    foreign.session.eventId = 'other-event';
    db.speakerComm.findUnique.mockResolvedValue(withTalk({}, foreign.session));
    db.cfpSubmission.findFirst.mockResolvedValue({ ...foreign, session: foreign.session });
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: false });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('unpublishes an unclaimed talk whose session is linked to the responding account under a different name', async () => {
    const renamed = sessionState([row(actor.id)], actor.id, 'Replacement Person');
    db.speakerComm.findUnique.mockResolvedValue({
      ...withTalk({ clerkUserId: null }, renamed.session),
    });
    db.cfpSubmission.findFirst.mockResolvedValue({ ...renamed, clerkUserId: null });
    db.session.findFirst.mockResolvedValue(renamed);
    expect(await loadSpeakerInvitation('talk', actor)).toMatchObject({ available: true });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledTimes(1);
    expect(db.session.updateMany).toHaveBeenCalledTimes(1);
  });
});
