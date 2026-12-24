/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cfpEditSchema } from '@/lib/cfp-validation';
import { cfpEditBlockReason } from '@/lib/cfp-submission-edit';
import { editCfpSubmission } from '@/app/(public)/speaker/submission-actions';

const state = vi.hoisted(() => ({ configured: true, actor: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() { return state.configured; },
  requirePageActor: state.actor,
}));
vi.mock('@/lib/db', () => ({ prisma: { cfpSubmission: { findFirst: state.read } } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const now = new Date('2027-01-01T12:00:00.000Z');
const event = {
  cfpOpen: true, cfpCloseDate: now, endDate: now, status: 'PUBLISHED', demoMode: false,
};
const fields = {
  firstName: ' Ada ', lastName: 'Lovelace', bio: 'b'.repeat(50),
  organization: 'Analytical Engines', jobTitle: 'Mathematician',
  linkedinUrl: 'https://example.org/ada', photoUrl: 'https://example.org/ada.jpg',
  talkTitle: 'Computing beyond arithmetic', talkAbstract: 'a'.repeat(100),
  talkFormat: 'SESSION', talkLevel: 'ALL_LEVELS',
};
const input = { submissionId: 'proposal', expectedUpdatedAt: now.toISOString(), fields };

describe('owner edit policy (#859)', () => {
  it.each(['SUBMITTED', 'UNDER_REVIEW'])('permits %s at the close and end instants', status => {
    expect(cfpEditBlockReason(status, event, now)).toBeNull();
  });
  it.each(['ACCEPTED', 'DECLINED', 'WAITLISTED', 'WITHDRAWN', 'CONFIRMED', 'NO_SHOW', 'UNKNOWN'])(
    'keeps %s read only', status => {
      expect(cfpEditBlockReason(status, event, now)).toMatch(/decision/i);
    },
  );
  it.each([
    { cfpOpen: false }, { demoMode: true }, { status: 'COMPLETED' }, { status: 'CANCELLED' },
    { endDate: new Date(+now - 1) }, { cfpCloseDate: new Date(+now - 1) },
  ])('respects the current event state %o', change => {
    expect(cfpEditBlockReason('SUBMITTED', { ...event, ...change }, now)).toBeTruthy();
  });

  it('applies the public form normalization to the allowed fields', () => {
    expect(cfpEditSchema.parse(input).fields).toEqual({ ...fields, firstName: 'Ada' });
  });
  it.each([
    { talkTitle: 'Discussing bullshit metrics' }, { talkTitle: 'tiny' }, { bio: 'short' }, { talkAbstract: 'short' },
    { linkedinUrl: '' }, { photoUrl: 'javascript:void(0)' }, { organization: ' ' },
    { coPresenters: [{ name: 'Ada Lovelace' }] },
    { coPresenters: [{ name: 'Another Person', email: 'someone@example.org' }] },
    { coPresenters: [{ name: 'Another Person' }, { name: 'Another   person' }] },
  ])('rejects invalid public form data %o', bad => {
    expect(cfpEditSchema.safeParse({ ...input, fields: { ...fields, ...bad } }).success).toBe(false);
  });
  it.each(['status', 'email', 'scores', 'reviewerNotes', 'organizerNotes', 'eventId',
    'clerkUserId', 'applicantId', 'recordingRelease', 'travelNeeds', 'sessionId', 'updatedAt'])(
    'rejects %s at either level', key => {
      const forbidden = { [key]: 'override' };
      expect(cfpEditSchema.safeParse({ ...input, ...forbidden }).success).toBe(false);
      expect(cfpEditSchema.safeParse({ ...input, fields: { ...fields, ...forbidden } }).success).toBe(false);
    },
  );
  it.each([undefined, null, 0, 'not-a-date', '2027-01-01'])('requires a version, rejects %s', expectedUpdatedAt => {
    expect(cfpEditSchema.safeParse({ ...input, expectedUpdatedAt }).success).toBe(false);
  });
});

describe('speaker edit action authentication', () => {
  beforeEach(() => {
    state.configured = true;
    vi.clearAllMocks();
  });
  it('denies unconfigured installs before looking up a submission', async () => {
    state.configured = false;
    expect(await editCfpSubmission(input)).toMatchObject({ ok: false });
    expect(state.actor).not.toHaveBeenCalled();
    expect(state.read).not.toHaveBeenCalled();
  });
  it('denies anonymous and incomplete identities before lookup', async () => {
    state.actor.mockRejectedValueOnce(new Error('redirect')).mockResolvedValueOnce({ id: ' ' });
    for (let i = 0; i < 2; i++) {
      expect(await editCfpSubmission(input)).toMatchObject({ ok: false, error: expect.stringMatching(/sign in/i) });
    }
    expect(state.read).not.toHaveBeenCalled();
  });
});
