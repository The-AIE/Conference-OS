/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { speakerSessionEditSchema } from '@/lib/speaker-session-edit-schema';
import { speakerSessionEditBlockReason } from '@/lib/speaker-session-edit';
import { editSpeakerSession } from '@/app/(public)/speaker/session-actions';

const state = vi.hoisted(() => ({
  configured: true,
  actor: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  sessionUpdateMany: vi.fn(),
  eventFind: vi.fn(),
  auditCreate: vi.fn(),
  queryRaw: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() { return state.configured; },
  requirePageActor: state.actor,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/speaker-portal', () => ({
  speakerPortalSubmissionWhere: async () => ({ clerkUserId: 'speaker' }),
  speakerPortalReadAccess: async () => ({
    where: { clerkUserId: 'speaker' },
    owns: (row: { clerkUserId: string | null }) => row.clerkUserId === 'speaker',
  }),
}));
vi.mock('@/lib/demo-mode-guard', () => ({
  DemoModeMutationError: class DemoModeMutationError extends Error {},
  assertNotDemoEvent: vi.fn(),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    cfpSubmission: { findFirst: state.findFirst, findUnique: state.findUnique, updateMany: state.updateMany },
    session: { updateMany: state.sessionUpdateMany },
    event: { findUniqueOrThrow: state.eventFind, findUnique: state.eventFind },
    auditLog: { create: state.auditCreate },
    $queryRaw: state.queryRaw,
    $transaction: state.transaction,
  },
}));

const now = new Date('2027-01-02T12:00:00.000Z');
const closedEvent = {
  cfpOpen: true,
  cfpCloseDate: new Date('2027-01-01T00:00:00.000Z'),
  endDate: new Date('2027-06-01T00:00:00.000Z'),
  status: 'PUBLISHED',
  demoMode: false,
};
const fields = {
  talkTitle: 'Computing beyond arithmetic',
  talkAbstract: 'a'.repeat(100),
  description: 'Public session description for the program.',
  talkFormat: 'SESSION' as const,
  talkLevel: 'ALL_LEVELS' as const,
  speakerNotes: '',
  avNeeds: '',
  videoUrl: '',
  slidesUrl: 'https://cdn.example/deck.pdf',
};
const input = {
  submissionId: 'talk-1',
  expectedUpdatedAt: now.toISOString(),
  expectedSession: {
    title: 'Original title here',
    description: 'b'.repeat(100),
    slidesUrl: null,
    sessionType: 'TALK' as const,
  },
  fields,
};

const ownedTalk = {
  id: 'talk-1',
  eventId: 'event-1',
  status: 'ACCEPTED',
  email: 'ada@example.org',
  clerkUserId: 'speaker',
  firstName: 'Ada',
  lastName: 'Lovelace',
  sessionId: 'session-1',
  talkTitle: 'Original title here',
  talkAbstract: 'b'.repeat(100),
  talkFormat: 'SESSION',
  talkLevel: 'ALL_LEVELS',
  speakerNotes: null,
  avNeeds: null,
  videoUrl: null,
  slidesUrl: null,
  updatedAt: now,
  event: { name: 'Harbor Forum', slug: 'harbor', ...closedEvent },
  session: {
    id: 'session-1',
    eventId: 'event-1',
    title: 'Original title here',
    description: 'b'.repeat(100),
    slidesUrl: null,
    sessionType: 'TALK',
    speakerName: 'Ada Lovelace',
    speakerClerkUserId: 'speaker',
    speakers: [{ clerkUserId: 'speaker' }],
  },
};

describe('post-cutoff session edit policy', () => {
  it.each(['ACCEPTED', 'CONFIRMED'])('permits %s after the CFP close instant', status => {
    expect(speakerSessionEditBlockReason(status, closedEvent, now)).toBeNull();
  });
  it.each(['DECLINED', 'WITHDRAWN'])('blocks %s talks', status => {
    expect(speakerSessionEditBlockReason(status, closedEvent, now)).toMatch(/Rejected or withdrawn/);
  });
  it.each(['SUBMITTED', 'UNDER_REVIEW', 'WAITLISTED', 'NO_SHOW'])(
    'keeps %s out of the session editor', status => {
      expect(speakerSessionEditBlockReason(status, closedEvent, now)).toBeTruthy();
    },
  );
  it('keeps accepted talks read-only while the CFP is still open', () => {
    expect(speakerSessionEditBlockReason('ACCEPTED', {
      ...closedEvent, cfpCloseDate: new Date('2027-02-01T00:00:00.000Z'),
    }, now)).toMatch(/after the CFP submission deadline/);
  });
  it('honors demo mode as an organizer lock', () => {
    expect(speakerSessionEditBlockReason('CONFIRMED', { ...closedEvent, demoMode: true }, now))
      .toMatch(/demo mode/);
  });
});

describe('session edit schema', () => {
  it('accepts the speaker-supplied session fields', () => {
    expect(speakerSessionEditSchema.parse(input).fields.talkTitle).toBe(fields.talkTitle);
  });
  it.each(['status', 'email', 'sessionId', 'startTime', 'roomId', 'isPublished', 'speakerName'])(
    'rejects %s', key => {
      expect(speakerSessionEditSchema.safeParse({ ...input, [key]: 'override' }).success).toBe(false);
      expect(speakerSessionEditSchema.safeParse({
        ...input, fields: { ...fields, [key]: 'override' },
      }).success).toBe(false);
    },
  );
  it('rejects a javascript slides URL', () => {
    expect(speakerSessionEditSchema.safeParse({
      ...input, fields: { ...fields, slidesUrl: 'javascript:alert(1)' },
    }).success).toBe(false);
  });
});

describe('session edit action authentication', () => {
  beforeEach(() => {
    state.configured = true;
    vi.clearAllMocks();
  });
  it('denies unconfigured installs before looking up a talk', async () => {
    state.configured = false;
    expect(await editSpeakerSession(input)).toMatchObject({ ok: false });
    expect(state.actor).not.toHaveBeenCalled();
    expect(state.findFirst).not.toHaveBeenCalled();
  });
  it('denies anonymous identities before lookup', async () => {
    state.actor.mockRejectedValueOnce(new Error('redirect'));
    expect(await editSpeakerSession(input)).toMatchObject({ ok: false, error: expect.stringMatching(/sign in/i) });
    expect(state.findFirst).not.toHaveBeenCalled();
  });
});

describe('session edit ownership writes', () => {
  beforeEach(() => {
    state.configured = true;
    vi.clearAllMocks();
    state.actor.mockResolvedValue({
      id: 'speaker', email: 'ada@example.org', verifiedEmails: ['ada@example.org'], role: 'attendee',
    });
    state.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({
      $queryRaw: state.queryRaw,
      cfpSubmission: { findUnique: state.findUnique, updateMany: state.updateMany },
      session: { updateMany: state.sessionUpdateMany },
      event: { findUniqueOrThrow: state.eventFind },
      auditLog: { create: state.auditCreate },
    }));
    state.findFirst.mockResolvedValue(ownedTalk);
    state.findUnique.mockResolvedValue(ownedTalk);
    state.eventFind.mockResolvedValue(closedEvent);
    state.updateMany.mockResolvedValue({ count: 1 });
    state.sessionUpdateMany.mockResolvedValue({ count: 1 });
    state.auditCreate.mockResolvedValue({ id: 'audit-1' });
    state.queryRaw.mockResolvedValue([]);
  });

  it('lets a non-admin owner save title, abstract, description and slides after cutoff', async () => {
    const result = await editSpeakerSession(input);
    expect(result).toMatchObject({ ok: true });
    expect(state.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        talkTitle: fields.talkTitle,
        talkAbstract: fields.talkAbstract,
        slidesUrl: fields.slidesUrl,
      }),
    }));
    expect(state.sessionUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        title: fields.talkTitle,
        description: fields.description,
        slidesUrl: fields.slidesUrl,
        sessionType: 'TALK',
      }),
    }));
  });

  it('keeps an organizer session type when the speaker does not change format', async () => {
    state.findFirst.mockResolvedValue({
      ...ownedTalk,
      session: { ...ownedTalk.session, sessionType: 'KEYNOTE' },
    });
    state.findUnique.mockResolvedValue({
      ...ownedTalk,
      session: { ...ownedTalk.session, sessionType: 'KEYNOTE' },
    });
    const result = await editSpeakerSession({
      ...input,
      expectedSession: { ...input.expectedSession, sessionType: 'KEYNOTE' },
    });
    expect(result).toMatchObject({ ok: true });
    expect(state.sessionUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ sessionType: 'KEYNOTE' }),
    }));
  });

  it('refuses a save when the linked session changed under the editor', async () => {
    state.findUnique.mockResolvedValue({
      ...ownedTalk,
      session: { ...ownedTalk.session, description: 'Organizer rewrite' },
    });
    expect(await editSpeakerSession(input)).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(state.updateMany).not.toHaveBeenCalled();
    expect(state.sessionUpdateMany).not.toHaveBeenCalled();
  });

  it('denies another speaker without writing', async () => {
    state.actor.mockResolvedValue({
      id: 'other', email: 'other@example.org', verifiedEmails: ['other@example.org'], role: 'attendee',
    });
    state.findFirst.mockResolvedValue(null);
    expect(await editSpeakerSession(input)).toMatchObject({
      ok: false, error: 'You can only edit your own accepted talks.',
    });
    expect(state.updateMany).not.toHaveBeenCalled();
    expect(state.sessionUpdateMany).not.toHaveBeenCalled();
  });
});
