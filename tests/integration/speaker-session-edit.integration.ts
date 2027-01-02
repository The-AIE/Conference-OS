/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import type { CfpStatus } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { editSpeakerSession } from '@/app/(public)/speaker/session-actions';
import { editCfpSubmission } from '@/app/(public)/speaker/submission-actions';
import { loadSpeakerSessionEditor } from '@/lib/speaker-session-edit';
import {
  persistSpeakerSlidesUpload,
  speakerSlidesDownloadAllowed,
} from '@/lib/speaker-slides-access';
import { speakerSlidesServeUrl } from '@/lib/speaker-slides-upload';

const state = vi.hoisted(() => ({ client: undefined as unknown, actor: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/auth', () => ({ isClerkConfigured: true, requirePageActor: state.actor }));
vi.mock('@/lib/event-member', () => ({ requireEventMemberAction: vi.fn(async () => null) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const profile = {
  firstName: 'Ada', lastName: 'Lovelace', bio: 'b'.repeat(50),
  organization: 'Engines', jobTitle: 'Mathematician',
  talkTitle: 'Original session title', talkAbstract: 'a'.repeat(100),
  talkFormat: 'SESSION' as const, talkLevel: 'ALL_LEVELS' as const,
};
const fields = {
  talkTitle: 'Revised session title',
  talkAbstract: 'c'.repeat(100),
  description: 'Updated public description',
  talkFormat: 'WORKSHOP' as const,
  talkLevel: 'INTERMEDIATE' as const,
  speakerNotes: 'Need a confidence monitor',
  avNeeds: 'HDMI',
  videoUrl: '',
  slidesUrl: 'https://cdn.example/revised.pdf',
};

describeWithPostgres('speaker session edits after CFP cutoff', getDb => {
  async function fixture(status: CfpStatus = 'ACCEPTED', owner = 'speaker') {
    const db = getDb().client;
    state.client = db;
    state.actor.mockResolvedValue({
      id: owner, email: undefined, verifiedEmails: [], role: 'attendee',
    });
    const now = Date.now();
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: 'Session edit', startDate: new Date(now + 86400000),
      endDate: new Date(now + 172800000), cfpOpen: true,
      cfpCloseDate: new Date(now - 60_000),
    } });
    const session = await db.session.create({ data: {
      eventId: event.id, title: profile.talkTitle, description: profile.talkAbstract,
      speakerName: 'Ada Lovelace', speakerClerkUserId: owner,
      startTime: new Date(now + 90000000), endTime: new Date(now + 93600000),
    } });
    await db.sessionSpeaker.create({ data: {
      sessionId: session.id, name: 'Ada Lovelace', clerkUserId: owner, displayOrder: 0,
    } });
    const submission = await db.cfpSubmission.create({ data: {
      ...profile, eventId: event.id, email: `${owner}@example.org`, status,
      clerkUserId: owner, sessionId: session.id,
    } });
    const request = {
      submissionId: submission.id,
      expectedUpdatedAt: submission.updatedAt.toISOString(),
      expectedSession: {
        title: session.title,
        description: session.description,
        slidesUrl: session.slidesUrl,
        sessionType: session.sessionType,
      },
      fields,
    };
    return { db, event, session, submission, request };
  }

  it('lets a non-admin owner update session details and slides after the cutoff', async () => {
    const { db, session, submission, request } = await fixture('CONFIRMED');
    const result = await editSpeakerSession(request);
    expect(result).toMatchObject({ ok: true });
    expect(await db.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } })).toMatchObject({
      talkTitle: fields.talkTitle, talkAbstract: fields.talkAbstract, slidesUrl: fields.slidesUrl,
      talkFormat: 'WORKSHOP', status: 'CONFIRMED',
    });
    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({
      title: fields.talkTitle, description: fields.description, slidesUrl: fields.slidesUrl,
      sessionType: 'WORKSHOP', speakerClerkUserId: 'speaker',
    });
    const preserved = await fixture('CONFIRMED', 'format-speaker');
    await preserved.db.session.update({
      where: { id: preserved.session.id },
      data: { sessionType: 'KEYNOTE' },
    });
    state.actor.mockResolvedValue({
      id: 'format-speaker', email: undefined, verifiedEmails: [], role: 'attendee',
    });
    expect(await editSpeakerSession({
      ...preserved.request,
      expectedSession: { ...preserved.request.expectedSession, sessionType: 'KEYNOTE' },
      fields: { ...preserved.request.fields, talkFormat: 'SESSION' },
    })).toMatchObject({ ok: true });
    expect(await preserved.db.session.findUniqueOrThrow({ where: { id: preserved.session.id } }))
      .toMatchObject({ sessionType: 'KEYNOTE' });
    const audits = await db.auditLog.findMany({ where: { entityId: submission.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'SPEAKER_SESSION_EDIT', actorId: 'speaker' });
  });

  it('lets a linked co-presenter edit and denies a different speaker', async () => {
    const { db, session, submission, request } = await fixture();
    await db.sessionSpeaker.create({ data: {
      sessionId: session.id, name: 'Grace Hopper', clerkUserId: 'copresenter', displayOrder: 1,
    } });
    state.actor.mockResolvedValue({
      id: 'copresenter', email: undefined, verifiedEmails: [], role: 'attendee',
    });
    expect(await loadSpeakerSessionEditor({
      id: 'copresenter', email: undefined, verifiedEmails: [],
    }, submission.id)).toMatchObject({ editor: { submissionId: submission.id } });
    expect(await editSpeakerSession(request)).toMatchObject({ ok: true });

    const other = await fixture('ACCEPTED', 'other-speaker');
    state.actor.mockResolvedValue({
      id: 'speaker', email: undefined, verifiedEmails: [], role: 'attendee',
    });
    expect(await editSpeakerSession(other.request)).toMatchObject({ ok: false });
    expect(await db.cfpSubmission.findUniqueOrThrow({ where: { id: other.submission.id } }))
      .toMatchObject({ talkTitle: profile.talkTitle });
    expect(await db.session.findUniqueOrThrow({ where: { id: other.session.id } }))
      .toMatchObject({ title: profile.talkTitle, slidesUrl: null });
  });

  it.each(['DECLINED', 'WITHDRAWN'] as const)('blocks %s talks', async status => {
    const { db, submission, request, session } = await fixture(status);
    expect(await editSpeakerSession(request)).toMatchObject({ ok: false });
    expect(await db.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } }))
      .toMatchObject({ talkTitle: profile.talkTitle });
    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
      .toMatchObject({ slidesUrl: null });
  });

  it('stores an uploaded slides file on the talk and denies another speaker', async () => {
    const { db, session, submission } = await fixture('CONFIRMED');
    const providerUrl = 'https://utfs.io/f/speaker-slides-deck';
    const saved = await persistSpeakerSlidesUpload({
      actor: { id: 'speaker', email: undefined, verifiedEmails: [] },
      submissionId: submission.id, sessionId: session.id, providerUrl,
      expectedUpdatedAt: submission.updatedAt.toISOString(),
      expectedSessionSlidesUrl: session.slidesUrl,
    });
    expect(saved?.serveUrl).toBe(speakerSlidesServeUrl(session.id));
    expect(await db.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } }))
      .toMatchObject({ slidesUrl: providerUrl });
    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
      .toMatchObject({ slidesUrl: saved?.serveUrl });
    expect(await speakerSlidesDownloadAllowed({
      actor: { id: 'speaker', email: undefined, verifiedEmails: [] },
      sessionId: session.id, eventId: session.eventId, submissionId: submission.id, published: false,
    })).toBe(true);
    expect(await speakerSlidesDownloadAllowed({
      actor: { id: 'other-speaker', email: undefined, verifiedEmails: [] },
      sessionId: session.id, eventId: session.eventId, submissionId: submission.id, published: false,
    })).toBe(false);
    const other = await fixture('CONFIRMED', 'other-speaker');
    await other.db.session.update({
      where: { id: other.session.id },
      data: { slidesUrl: 'https://cdn.example/organizer-deck.pdf' },
    });
    expect(await persistSpeakerSlidesUpload({
      actor: { id: 'other-speaker', email: undefined, verifiedEmails: [] },
      submissionId: other.submission.id,
      sessionId: other.session.id,
      providerUrl: 'https://utfs.io/f/speaker-slides-late',
      expectedUpdatedAt: other.submission.updatedAt.toISOString(),
      expectedSessionSlidesUrl: other.session.slidesUrl,
    })).toBeNull();
    expect(await other.db.session.findUniqueOrThrow({ where: { id: other.session.id } }))
      .toMatchObject({ slidesUrl: 'https://cdn.example/organizer-deck.pdf' });
  });

  it('refuses a slides write after the co-presenter link is removed', async () => {
    const { db, session, submission } = await fixture('CONFIRMED');
    await db.sessionSpeaker.create({ data: {
      sessionId: session.id, name: 'Grace Hopper', clerkUserId: 'copresenter', displayOrder: 1,
    } });
    await db.sessionSpeaker.deleteMany({
      where: { sessionId: session.id, clerkUserId: 'copresenter' },
    });
    expect(await persistSpeakerSlidesUpload({
      actor: { id: 'copresenter', email: undefined, verifiedEmails: [] },
      submissionId: submission.id,
      sessionId: session.id,
      providerUrl: 'https://utfs.io/f/speaker-slides-revoked',
      expectedUpdatedAt: submission.updatedAt.toISOString(),
      expectedSessionSlidesUrl: session.slidesUrl,
    })).toBeNull();
    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
      .toMatchObject({ slidesUrl: null });
    expect(await db.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } }))
      .toMatchObject({ slidesUrl: null });
  });

  it('keeps pre-cutoff proposal editing unchanged and refuses session edits while the CFP is open', async () => {
    const { db, event, submission, request } = await fixture('SUBMITTED');
    await db.event.update({
      where: { id: event.id },
      data: { cfpOpen: true, cfpCloseDate: new Date(Date.now() + 86400000) },
    });
    const open = await db.cfpSubmission.update({
      where: { id: submission.id },
      data: { status: 'SUBMITTED', sessionId: null },
    });
    expect(await editCfpSubmission({
      submissionId: open.id,
      expectedUpdatedAt: open.updatedAt.toISOString(),
      fields: {
        firstName: 'Ada', lastName: 'Lovelace', bio: 'b'.repeat(50),
        organization: 'Engines', jobTitle: 'Mathematician',
        linkedinUrl: 'https://example.org/ada', photoUrl: 'https://example.org/ada.jpg',
        talkTitle: 'Still a proposal edit', talkAbstract: 'a'.repeat(100),
        talkFormat: 'SESSION', talkLevel: 'ALL_LEVELS',
      },
    })).toMatchObject({ ok: true });
    const accepted = await db.cfpSubmission.update({
      where: { id: submission.id },
      data: { status: 'ACCEPTED' },
    });
    expect(await editSpeakerSession({
      ...request, expectedUpdatedAt: accepted.updatedAt.toISOString(),
      expectedSession: request.expectedSession,
    })).toMatchObject({ ok: false });
  });
});
