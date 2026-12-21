/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lockSessionForSpeakerLinkSql } from '@/lib/speaker-account-link';
import { loadSpeakerInvitation, respondToSpeakerInvitation } from '@/lib/speaker-response';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  speakerComm: { findUnique: vi.fn() },
  cfpSubmission: { updateMany: vi.fn() },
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
    event: { demoMode: false, startDate: new Date('2099-01-01') },
    updatedAt: new Date(),
  },
};

describe('talk-specific speaker responses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.speakerComm.findUnique.mockResolvedValue(record);
    db.cfpSubmission.updateMany.mockResolvedValue({count:1});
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
      session: { id: 'sess', speakers: speakers.map(clerkUserId => ({ clerkUserId })) },
    },
  });
  beforeEach(() => {
    vi.clearAllMocks();
    db.$queryRaw.mockResolvedValue([{ id: 'sess' }]);
    db.cfpSubmission.updateMany.mockResolvedValue({ count: 1 });
    db.session.updateMany.mockResolvedValue({ count: 1 });
  });

  it('unpublishes a published single-speaker session in the decline transaction', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    db.session.findFirst.mockResolvedValue({ speakerClerkUserId: actor.id, speakers: [{ clerkUserId: actor.id }] });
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
        speakers: { none: { OR: [{ clerkUserId: null }, { clerkUserId: { not: actor.id } }] } },
      },
      data: { isPublished: false },
    });
    expect(db.cfpSubmissionNote.create).toHaveBeenCalledTimes(1);
  });

  it('unpublishes when the session has no speaker rows and no other primary account', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([]));
    db.session.findFirst.mockResolvedValue({ speakerClerkUserId: null, speakers: [] });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.$queryRaw).toHaveBeenCalledWith(lockSessionForSpeakerLinkSql('sess'));
    expect(db.session.updateMany).toHaveBeenCalledTimes(1);
  });

  it('keeps a multi-speaker session published when a co-presenter remains', async () => {
    // Loaded state shows only this presenter, but a co-presenter row exists by the time of the write.
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    db.session.findFirst.mockResolvedValue({
      speakerClerkUserId: actor.id,
      speakers: [{ clerkUserId: actor.id }, { clerkUserId: 'co-presenter' }],
    });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.cfpSubmission.updateMany).toHaveBeenCalledTimes(1);
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });

  it('keeps the session published when an unlinked co-presenter row or another primary account remains', async () => {
    db.speakerComm.findUnique.mockResolvedValue(linked([actor.id]));
    db.session.findFirst.mockResolvedValueOnce({ speakerClerkUserId: null, speakers: [{ clerkUserId: actor.id }, { clerkUserId: null }] });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    db.session.findFirst.mockResolvedValueOnce({ speakerClerkUserId: 'other-primary', speakers: [{ clerkUserId: actor.id }] });
    await respondToSpeakerInvitation('talk', actor, 'decline');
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
    db.session.findFirst.mockResolvedValue({ speakerClerkUserId: actor.id, speakers: [{ clerkUserId: actor.id }] });
    await respondToSpeakerInvitation('talk', actor, 'accept');
    db.cfpSubmission.updateMany.mockResolvedValueOnce({ count: 0 });
    await respondToSpeakerInvitation('talk', actor, 'decline');
    db.speakerComm.findUnique.mockResolvedValue(record);
    await respondToSpeakerInvitation('talk', actor, 'decline');
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.session.updateMany).not.toHaveBeenCalled();
  });
});
