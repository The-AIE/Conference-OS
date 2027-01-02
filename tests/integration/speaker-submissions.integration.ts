/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import type { CfpStatus } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { loadSpeakerSubmissions } from '@/lib/speaker-submissions';
import { loadSpeakerPortalTalks } from '@/lib/speaker-portal';
import { loadSpeakerInvitation, respondToSpeakerInvitation } from '@/lib/speaker-response';

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));

describeWithPostgres('speaker submission list (#864)', getDb => {
  function fixture() {
    const db = getDb().client;
    state.client = db;
    const email = `a_b${randomUUID()}@example.org`;
    const actor = {
      id: randomUUID(), email: undefined, verifiedEmails: [email], role: 'attendee',
      firstName: 'Ada', lastName: 'Lovelace', imageUrl: null,
    };
    const createEvent = (name: string, open = true) => db.event.create({ data: {
      slug: randomUUID(), name, startDate: new Date(Date.now() + 86400000),
      endDate: new Date(Date.now() + 172800000), cfpOpen: open,
    } });
    const submit = (eventId: string, status: CfpStatus, owner: string | null = actor.id, address = email) =>
      db.cfpSubmission.create({ data: {
        eventId, status, clerkUserId: owner, email: address, firstName: 'Ada', lastName: 'Lovelace',
        bio: 'Private bio', talkTitle: randomUUID(), talkAbstract: 'Private abstract',
        talkFormat: 'SESSION', talkLevel: 'ALL_LEVELS',
      } });
    return { actor, db, createEvent, submit, email };
  }

  it('returns every owned status and only verified unclaimed matches without writing or leaking details', async () => {
    const { actor, db, createEvent, submit, email } = fixture();
    const event = await createEvent('Open');
    const closed = await createEvent('Closed', false);
    const statuses: CfpStatus[] = ['SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'CONFIRMED',
      'NO_SHOW', 'WITHDRAWN', 'WAITLISTED', 'DECLINED'];
    const owned = await Promise.all(statuses.map(status => submit(event.id, status, actor.id, 'old@example.org')));
    const unclaimed = await submit(closed.id, 'SUBMITTED', null, email.toUpperCase());
    await submit(event.id, 'SUBMITTED', randomUUID());
    await submit(event.id, 'SUBMITTED', null, email.replace('_', 'x'));
    const snapshot = () => db.cfpSubmission.findMany({
      where: { eventId: { in: [event.id, closed.id] } }, orderBy: { id: 'asc' },
    });
    const before = await snapshot();
    const { rows, partial } = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      state.client = tx;
      return loadSpeakerSubmissions(actor);
    });
    state.client = db;
    expect(partial).toBe(false);
    expect(rows).toHaveLength(owned.length + 1);
    for (const row of owned) {
      expect(rows.find(item => item.id === row.id)).toEqual({
        id: row.id, eventName: event.name, talkTitle: row.talkTitle, status: row.status,
        editBlockReason: ['SUBMITTED', 'UNDER_REVIEW'].includes(row.status)
          ? null : 'Only proposals awaiting a decision can be edited.',
      });
    }
    expect(rows.find(item => item.id === unclaimed.id)).toMatchObject({
      eventName: closed.name, editBlockReason: 'CFP is not currently open for this event',
    });
    const { rows: withoutEmail } = await loadSpeakerSubmissions({ ...actor, verifiedEmails: [] });
    expect(withoutEmail.map(row => row.id).sort()).toEqual(owned.map(row => row.id).sort());
    expect(await snapshot()).toEqual(before);
  });

  it('shows withdrawal without attributing cause and leaves the other invitation actionable', async () => {
    const { actor, db, createEvent, submit, email } = fixture();
    const first = await createEvent('First event');
    const second = await createEvent('Second event');
    const declined = await submit(first.id, 'ACCEPTED', null);
    const pending = await submit(second.id, 'ACCEPTED');
    const withdrawn = await submit(first.id, 'WITHDRAWN');
    await db.cfpSubmissionNote.create({ data: {
      submissionId: withdrawn.id, authorClerkId: actor.id, authorName: 'Organizer',
      stage: 'WITHDRAWN', body: 'Speaker declined the invitation.',
    } });
    for (const row of [declined, pending]) {
      await db.speakerComm.create({ data: {
        id: 'cfp-accepted-' + row.id, cfpSubmissionId: row.id, eventId: row.eventId,
        recipientEmail: email, recipientName: 'Ada', commType: 'CFP_ACCEPTED', subject: 'Test', body: 'Test',
        status: 'SENT', sentAt: new Date(Date.now() - 60000),
      } });
    }
    expect((await loadSpeakerPortalTalks(actor)).filter(talk => talk.canRespond)).toHaveLength(2);
    await respondToSpeakerInvitation(declined.id, actor, 'decline');
    // The same account can write a matching organizer note. A prior decline
    // can also survive a later organizer decision. Neither indicates the cause.
    async function checkWithdrawals() {
      const { rows } = await loadSpeakerSubmissions(actor);
      expect(rows.filter(row => row.status === 'WITHDRAWN').map(row => row.id).sort())
        .toEqual([declined.id, withdrawn.id].sort());
      for (const row of rows) {
        expect(row).not.toHaveProperty('declinedInvitation');
        expect(row).not.toHaveProperty('organizerNotes');
      }
    }
    await checkWithdrawals();
    for (const status of ['UNDER_REVIEW', 'WITHDRAWN'] as const) {
      await db.cfpSubmission.update({ where: { id: declined.id }, data: { status } });
    }
    await checkWithdrawals();
    expect((await loadSpeakerSubmissions({ ...actor, id: 'someone-else' })).rows).toEqual([]);
    expect(await loadSpeakerPortalTalks(actor)).toMatchObject([{ id: pending.id, canRespond: true }]);
  });

  it('keeps the portal deadline tied to the same acceptance notice as the speaker response route', async () => {
    const { actor, db, createEvent, submit, email } = fixture();
    const event = await createEvent('Deadline fixture');
    const original = await submit(event.id, 'ACCEPTED');
    const missing = await submit(event.id, 'ACCEPTED');
    const recent = await submit(event.id, 'ACCEPTED');
    const now = new Date();
    const DAY = 86_400_000;
    async function sent(talkId: string, id: string, daysAgo: number) {
      const sentAt = new Date(now.getTime() - daysAgo * DAY);
      return db.speakerComm.create({ data: {
        id, cfpSubmissionId: talkId, eventId: event.id, recipientEmail: email,
        recipientName: 'Ada', commType: 'CFP_ACCEPTED', subject: 'Test', body: 'Test',
        status: 'SENT', sentAt, createdAt: sentAt,
      } });
    }
    await sent(original.id, 'cfp-accepted-' + original.id, 8);
    await sent(original.id, 'cfp-accepted-' + randomUUID(), 1);
    await sent(missing.id, randomUUID(), 1);
    await sent(recent.id, 'cfp-accepted-' + recent.id, 3);
    const talks = await loadSpeakerPortalTalks(actor, now);
    const response = await loadSpeakerInvitation(original.id, actor);
    const pending = await loadSpeakerInvitation(recent.id, actor);
    expect(response?.window.state).toBe('overdue');
    expect(pending?.window.state).toBe('pending');
    expect(await loadSpeakerInvitation(missing.id, actor)).toBeNull();
    expect.soft(talks.find(t => t.id === original.id)).toMatchObject({
      canRespond: false, invitation: response!.window,
    });
    expect.soft(talks.find(t => t.id === missing.id)).toMatchObject({
      canRespond: false, invitation: { state: 'inactive' },
    });
    expect(talks.find(t => t.id === recent.id)).toMatchObject({
      canRespond: true, invitation: pending!.window,
    });
  });
});
