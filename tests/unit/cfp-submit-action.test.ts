/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cfpLegacyReplaySchema, cfpSubmissionSchema, createCfpRequestId } from '@/lib/cfp-validation';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  requireRole: vi.fn(),
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  cfpSubmissionCreate: vi.fn(),
  cfpSubmissionFindUnique: vi.fn(),
  cfpEmailMatchQuery: vi.fn(),
  speakerCommCreate: vi.fn(),
  speakerCommFindUnique: vi.fn(),
  speakerCommUpdateMany: vi.fn(),
  sendEmail: vi.fn(),
  notifyCfpReceived: vi.fn(),
  notifySlackCfpSubmission: vi.fn(),
  resolveAvatarUrl: vi.fn(),
  subscribeCfpSubmitterToEsp: vi.fn(),
  after: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
  requireRole: mocks.requireRole,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.cfpEmailMatchQuery,
    event: { findUnique: mocks.eventFindUnique },
    cfpSubmission: {
      create: mocks.cfpSubmissionCreate,
      findUnique: mocks.cfpSubmissionFindUnique,
    },
    speakerComm: {
      create: mocks.speakerCommCreate,
      findUnique: mocks.speakerCommFindUnique,
      updateMany: mocks.speakerCommUpdateMany,
    },
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/cfp-comms', () => ({
  notifyCfpReceived: mocks.notifyCfpReceived,
  notifyCfpStatusChange: vi.fn(),
}));
vi.mock('@/lib/person-avatar', () => ({ resolveAvatarUrl: mocks.resolveAvatarUrl }));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackCfpSubmission: mocks.notifySlackCfpSubmission,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));
vi.mock('@/lib/esp/cfp-submission-subscribe', () => ({
  subscribeCfpSubmitterToEsp: mocks.subscribeCfpSubmitterToEsp,
}));
// Same shape as tests/unit/registration-recovery-email.test.ts: record the
// callback and do not run it until the assertion asks.
vi.mock('next/server', () => ({ after: mocks.after }));

import { submitCfpProposal } from '../../src/app/(public)/events/[eventSlug]/cfp/actions';

const validProposal = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  bio: 'B'.repeat(50),
  photoUrl: 'https://example.com/ada.jpg',
  organization: 'Analytical Engines',
  jobTitle: 'Mathematician',
  linkedinUrl: 'https://www.linkedin.com/in/ada',
  talkTitle: 'Computing beyond arithmetic',
  talkAbstract: 'A'.repeat(100),
  talkFormat: 'SESSION',
  talkLevel: 'ALL_LEVELS',
  trackPreference: 'track-ai',
  travelNeeds: false,
  recordingRelease: true,
};
const REQUEST_NONCE = '9b3f3d92-e4ca-4f03-8a9a-2f8b7f489f22';
let requestId: string;

function storedSubmission(overrides: Record<string, unknown> = {}) {
  return {
    id: requestId,
    eventId: 'event-1',
    firstName: validProposal.firstName,
    lastName: validProposal.lastName,
    email: validProposal.email,
    talkTitle: validProposal.talkTitle,
    talkFormat: validProposal.talkFormat,
    talkLevel: validProposal.talkLevel,
    ...overrides,
  };
}

describe('submitCfpProposal input boundary', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(validProposal),
      REQUEST_NONCE
    );
    mocks.getCurrentUser.mockResolvedValue({ id: 'user_1', email: 'ada@example.com', verifiedEmails: ['ada@example.com'], firstName: 'Ada', lastName: 'Lovelace', imageUrl: null, role: 'USER' });
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      slug: 'cosmic-2027',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });
    mocks.cfpSubmissionCreate.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'submission-1', ...data })
    );
    mocks.cfpSubmissionFindUnique.mockResolvedValue(null);
    mocks.cfpEmailMatchQuery.mockResolvedValue([]);
    mocks.speakerCommCreate.mockResolvedValue({ id: 'comm-1', status: 'PENDING' });
    mocks.speakerCommFindUnique.mockResolvedValue(null);
    mocks.speakerCommUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.notifyCfpReceived.mockResolvedValue({ emailed: true, commType: 'CFP_RECEIVED' });
    mocks.notifySlackCfpSubmission.mockResolvedValue(undefined);
    mocks.resolveAvatarUrl.mockReturnValue(null);
    mocks.subscribeCfpSubmitterToEsp.mockResolvedValue({ status: 'skipped' });
  });

  it('rejects a new proposal from a signed-out caller before any write', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: false,
      error: 'Sign in or create an account to submit a proposal',
    });
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
  });

  it.each(['photoUrl', 'organization', 'jobTitle', 'linkedinUrl'])(
    'rejects a proposal missing the required speaker detail %s',
    async (field) => {
      const { [field]: _omit, ...rest } = validProposal as Record<string, unknown>;
      void _omit;
      await expect(
        submitCfpProposal('event-1', requestId, rest)
      ).resolves.toMatchObject({ success: false });
      expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    }
  );

  it('rejects a bot-classified request before any database or provider call (#960)', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({ success: false, error: 'blocked' });

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown key', { ...validProposal, eventId: 'event-other' }],
    ['unsafe URL', { ...validProposal, websiteUrl: 'javascript:alert(1)' }],
    ['invalid enum', { ...validProposal, talkFormat: 'WEBINAR' }],
  ])('rejects %s before any database or provider call', async (_name, proposal) => {
    await expect(submitCfpProposal('event-1', requestId, proposal)).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('rejects an unsafe identity-provider avatar before persisting it', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user-1',
      imageUrl: 'javascript:alert(1)',
    });
    mocks.resolveAvatarUrl.mockReturnValue('javascript:alert(1)');

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: false,
      error: 'An error occurred while submitting your proposal. Please try again.',
    });

    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects an invalid event identifier before any database or provider call', async () => {
    await expect(submitCfpProposal('', requestId, validProposal)).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('rejects an invalid request identifier before any database or provider call', async () => {
    await expect(
      submitCfpProposal('event-1', 'predictable-id', validProposal)
    ).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects a track from another event before writes or provider calls', async () => {
    const proposal = { ...validProposal, trackPreference: 'track-foreign' };
    const foreignRequestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(proposal),
      REQUEST_NONCE
    );
    await expect(
      submitCfpProposal('event-1', foreignRequestId, proposal)
    ).resolves.toEqual({ success: false, error: 'Choose a track from this event' });

    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'event-1' } })
    );
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it.each([
    ['missing event', null, 'Event not found'],
    [
      'closed CFP',
      {
        id: 'event-1',
        name: 'Cosmic 2027',
        cfpOpen: false,
        cfpCloseDate: null,
        tracks: [],
      },
      'CFP is not currently open for this event',
    ],
    [
      'past deadline',
      {
        id: 'event-1',
        name: 'Cosmic 2027',
        cfpOpen: true,
        cfpCloseDate: new Date('2020-01-01T00:00:00.000Z'),
        tracks: [],
      },
      'CFP submission deadline has passed',
    ],
  ])('rejects a %s before identity, writes, or notifications', async (_name, event, error) => {
    mocks.eventFindUnique.mockResolvedValue(event);

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toEqual({
      success: false,
      error,
    });

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('stores canonical values and escapes hostile confirmation HTML', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: '<Cosmic & Co>',
      slug: 'cosmic-2027',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });
    const proposal = {
      ...validProposal,
      firstName: ' <Ada & "Grace"> ',
      talkTitle: 'A <script>alert("x")</script> talk',
      websiteUrl: ' https://example.com ',
    };
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(proposal),
      REQUEST_NONCE
    );

    const result = await submitCfpProposal(' event-1 ', requestId, proposal);

    expect(result).toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.cfpSubmissionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event-1',
        id: requestId,
        firstName: '<Ada & "Grace">',
        websiteUrl: 'https://example.com/',
        trackPreference: 'AI & Society',
      }),
    });

    expect(mocks.notifyCfpReceived).toHaveBeenCalledWith({
      submissionId: requestId,
      eventId: 'event-1',
      eventSlug: 'cosmic-2027',
      email: 'ada@example.com',
      firstName: '<Ada & "Grace">',
      lastName: 'Lovelace',
      talkTitle: 'A <script>alert("x")</script> talk',
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      eventName: '<Cosmic & Co>',
    });
    expect(mocks.notifySlackCfpSubmission).toHaveBeenCalledWith({
      eventId: 'event-1',
      eventName: '<Cosmic & Co>',
      submissionId: requestId,
      talkTitle: 'A <script>alert("x")</script> talk',
      talkFormat: 'SESSION',
    });
  });

  it('stores named co-presenters with the proposal, and nothing for a solo proposal (#723)', async () => {
    const proposal = {
      ...validProposal,
      coPresenters: [
        { name: ' Grace Hopper ', organization: 'US Navy', linkedinUrl: 'https://www.linkedin.com/in/grace' },
        { name: 'Katherine Johnson' },
      ],
    };
    requestId = await createCfpRequestId('event-1', cfpSubmissionSchema.parse(proposal), REQUEST_NONCE);

    const result = await submitCfpProposal('event-1', requestId, proposal);

    expect(result.success).toBe(true);
    const stored = mocks.cfpSubmissionCreate.mock.calls[0][0].data.coPresentersJson;
    expect(JSON.parse(stored)).toEqual([
      { name: 'Grace Hopper', organization: 'US Navy', linkedinUrl: 'https://www.linkedin.com/in/grace' },
      { name: 'Katherine Johnson' },
    ]);

    mocks.cfpSubmissionCreate.mockClear();
    const soloId = await createCfpRequestId('event-1', cfpSubmissionSchema.parse(validProposal), REQUEST_NONCE);
    await submitCfpProposal('event-1', soloId, validProposal);

    expect(mocks.cfpSubmissionCreate.mock.calls[0][0].data.coPresentersJson).toBeNull();
  });

  describe('pre-requirement payloads (no photo/organization/job title/LinkedIn)', () => {
    const legacyProposal = {
      firstName: validProposal.firstName,
      lastName: validProposal.lastName,
      email: validProposal.email,
      bio: validProposal.bio,
      talkTitle: validProposal.talkTitle,
      talkAbstract: validProposal.talkAbstract,
      talkFormat: validProposal.talkFormat,
      talkLevel: validProposal.talkLevel,
      trackPreference: validProposal.trackPreference,
      travelNeeds: false,
      recordingRelease: true,
    };

    it('still resolves a retry of an already-committed submission', async () => {
      requestId = await createCfpRequestId(
        'event-1',
        cfpLegacyReplaySchema.parse(legacyProposal),
        REQUEST_NONCE
      );
      mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
      mocks.notifyCfpReceived.mockResolvedValue({
        emailed: false,
        commType: 'CFP_RECEIVED',
        alreadySent: true,
      });

      await expect(
        submitCfpProposal('event-1', requestId, legacyProposal)
      ).resolves.toMatchObject({ success: true });
      expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    });

    it('never creates a new submission', async () => {
      requestId = await createCfpRequestId(
        'event-1',
        cfpLegacyReplaySchema.parse(legacyProposal),
        REQUEST_NONCE
      );
      mocks.cfpSubmissionFindUnique.mockResolvedValue(null);

      await expect(
        submitCfpProposal('event-1', requestId, legacyProposal)
      ).resolves.toMatchObject({ success: false });
      expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['not open', { cfpOpen: false, cfpCloseDate: null, status: 'PUBLISHED', endDate: new Date('2027-06-01T00:00:00.000Z') }, 'CFP is not currently open for this event'],
    ['past the close instant', { cfpOpen: true, cfpCloseDate: new Date('2020-01-01T00:00:00.000Z'), status: 'PUBLISHED', endDate: new Date('2027-06-01T00:00:00.000Z') }, 'CFP submission deadline has passed'],
    ['already ended', { cfpOpen: true, cfpCloseDate: new Date('2027-06-01T00:00:00.000Z'), status: 'PUBLISHED', endDate: new Date('2020-01-01T00:00:00.000Z') }, 'This event has ended'],
    ['cancelled', { cfpOpen: true, cfpCloseDate: null, status: 'CANCELLED', endDate: new Date('2027-06-01T00:00:00.000Z') }, 'This event has been cancelled'],
    ['completed', { cfpOpen: true, cfpCloseDate: null, status: 'COMPLETED', endDate: new Date('2027-06-01T00:00:00.000Z') }, 'This event is completed'],
  ] as const)('rejects a new proposal when the event is %s and does not create a submission', async (_name, eventFields, error) => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      slug: 'cosmic-2027',
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
      ...eventFields,
    });

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toEqual({
      success: false,
      error,
    });
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it('still accepts a committed request-id replay after the event is completed and the deadline has passed', async () => {
    mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      slug: 'cosmic-2027',
      cfpOpen: true,
      cfpCloseDate: new Date('2020-01-01T00:00:00.000Z'),
      status: 'COMPLETED',
      endDate: new Date('2020-06-01T00:00:00.000Z'),
      timezone: 'America/New_York',
      tracks: [],
    });
    mocks.notifyCfpReceived.mockResolvedValue({
      emailed: false,
      commType: 'CFP_RECEIVED',
      alreadySent: true,
    });

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
  });

  it('replays a committed submission after the CFP closes and its track is removed', async () => {
    mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      slug: 'cosmic-2027',
      cfpOpen: false,
      cfpCloseDate: new Date('2020-01-01T00:00:00.000Z'),
      tracks: [],
    });
    mocks.notifyCfpReceived.mockResolvedValue({
      emailed: false,
      commType: 'CFP_RECEIVED',
      alreadySent: true,
    });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });

    expect(mocks.notifyCfpReceived).toHaveBeenCalledOnce();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: requestId })
    );
  });

  it('resolves a concurrent create race to the same payload-bound submission', async () => {
    mocks.cfpSubmissionFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedSubmission());
    mocks.cfpSubmissionCreate.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: 'P2002' })
    );
    mocks.speakerCommCreate.mockResolvedValue({ status: 'PENDING' });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.notifyCfpReceived).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: requestId, eventId: 'event-1' })
    );
  });

  it('rejects a changed payload that reuses a prior request ID', async () => {
    const changedProposal = { ...validProposal, firstName: 'Grace' };

    await expect(
      submitCfpProposal('event-1', requestId, changedProposal)
    ).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });
    expect(mocks.cfpSubmissionFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('records a failed email delivery without failing the committed submission', async () => {
    mocks.notifyCfpReceived.mockResolvedValue({
      emailed: false,
      commType: 'CFP_RECEIVED',
      error: 'provider failed',
    });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.notifyCfpReceived).toHaveBeenCalledOnce();
  });

  it('leaves replay delivery idempotency to the notification boundary', async () => {
    mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
    mocks.notifyCfpReceived.mockResolvedValue({
      emailed: false,
      commType: 'CFP_RECEIVED',
      alreadySent: true,
    });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.notifyCfpReceived).toHaveBeenCalledOnce();
  });

  const verifiedCaller = (email: string) => ({
    id: 'user_speaker',
    email,
    firstName: null,
    lastName: null,
    imageUrl: null,
    role: 'attendee',
  });

  it('shows the earlier-proposal count to a caller signed in with that email verified (#2001)', async () => {
    const proposal = { ...validProposal, email: 'ADA@Example.com' };
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(proposal),
      REQUEST_NONCE
    );
    mocks.getCurrentUser.mockResolvedValue(verifiedCaller('ada@example.com'));
    mocks.cfpEmailMatchQuery.mockResolvedValue([{ id: 'earlier-1' }, { id: requestId }, { id: 'earlier-2' }]);

    const result = await submitCfpProposal('event-1', requestId, proposal);

    expect(result).toMatchObject({
      success: true,
      data: {
        submissionId: requestId,
        notice: "You've already sent us 2 proposals for this event with this email.",
      },
    });
    const [query] = mocks.cfpEmailMatchQuery.mock.calls[0];
    expect(query.text).toContain('FROM "CfpSubmission"');
    expect(query.values).toEqual(['event-1', expect.any(String), ['ada@example.com']]);
  });

  it('hides the notice from anonymous and unverified callers without counting (#2001)', async () => {
    mocks.cfpEmailMatchQuery.mockResolvedValue([{ id: 'earlier-1' }]);
    mocks.getCurrentUser.mockResolvedValue(verifiedCaller('someone-else@example.com'));
    const otherAccount = await submitCfpProposal('event-1', requestId, validProposal);
    expect(otherAccount.success).toBe(true);
    expect(otherAccount.data).not.toHaveProperty('notice');
    expect(mocks.cfpEmailMatchQuery).not.toHaveBeenCalled();
  });

  it('shows the notice for a verified secondary email and hides it for an unverified one (#2001)', async () => {
    const ada = {
      ...verifiedCaller('ada@personal.example'),
      verifiedEmails: ['ada@personal.example', 'ada@work.example'],
    };
    mocks.cfpEmailMatchQuery.mockResolvedValue([{ id: 'earlier-1' }]);

    const workProposal = { ...validProposal, email: 'ada@work.example' };
    requestId = await createCfpRequestId('event-1', cfpSubmissionSchema.parse(workProposal), REQUEST_NONCE);
    mocks.getCurrentUser.mockResolvedValue(ada);
    const secondary = await submitCfpProposal('event-1', requestId, workProposal);
    expect(secondary).toMatchObject({
      success: true,
      data: { notice: "You've already sent us 1 proposal for this event with this email." },
    });
    expect(mocks.cfpEmailMatchQuery.mock.calls[0][0].values).toEqual([
      'event-1',
      expect.any(String),
      ['ada@work.example'],
    ]);

    mocks.cfpEmailMatchQuery.mockClear();
    const unverifiedProposal = { ...validProposal, email: 'ada@unverified.example' };
    requestId = await createCfpRequestId('event-1', cfpSubmissionSchema.parse(unverifiedProposal), REQUEST_NONCE);
    const unverified = await submitCfpProposal('event-1', requestId, unverifiedProposal);
    expect(unverified.success).toBe(true);
    expect(unverified.data).not.toHaveProperty('notice');
    expect(mocks.cfpEmailMatchQuery).not.toHaveBeenCalled();
  });

  it('uses the singular for one earlier proposal and never blocks when the lookup fails (#2001)', async () => {
    mocks.getCurrentUser.mockResolvedValue(verifiedCaller(validProposal.email));
    mocks.cfpEmailMatchQuery.mockResolvedValueOnce([{ id: 'earlier-1' }]);
    const first = await submitCfpProposal('event-1', requestId, validProposal);
    expect(first.data).toMatchObject({
      notice: "You've already sent us 1 proposal for this event with this email.",
    });

    mocks.cfpEmailMatchQuery.mockRejectedValueOnce(new Error('db down'));
    const second = await submitCfpProposal('event-1', requestId, validProposal);
    expect(second.success).toBe(true);
    expect(second.data).not.toHaveProperty('notice');
  });

  it('passes event copy through the safe notification boundary', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic\r\nBcc: attacker@example.com\u0000 2027',
      slug: 'cosmic-2027',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });

    await submitCfpProposal('event-1', requestId, validProposal);

    expect(mocks.notifyCfpReceived).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'Cosmic\r\nBcc: attacker@example.com\u0000 2027',
      })
    );
  });

  it('schedules Beehiiv subscribe once after the response and still succeeds when that helper throws (#2309)', async () => {
    mocks.subscribeCfpSubmitterToEsp.mockRejectedValue(new Error('beehiiv down'));

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    // The provider work is not part of the response.
    expect(mocks.subscribeCfpSubmitterToEsp).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(1);

    await expect(mocks.after.mock.calls[0][0]()).rejects.toThrow('beehiiv down');
    expect(mocks.subscribeCfpSubmitterToEsp).toHaveBeenCalledTimes(1);
    expect(mocks.subscribeCfpSubmitterToEsp).toHaveBeenCalledWith({
      submissionId: requestId,
      verifiedAccountEmails: ['ada@example.com'],
    });
  });

  it('stores a proposal that uses someone else\'s email and passes only the account\'s verified emails (#2309)', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_1',
      email: 'owner@example.com',
      verifiedEmails: ['owner@example.com'],
      firstName: 'Ada',
      lastName: 'Lovelace',
      imageUrl: null,
      role: 'USER',
    });

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toMatchObject({
      success: true,
      data: { submissionId: requestId },
    });
    expect(mocks.cfpSubmissionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await mocks.after.mock.calls[0][0]();
    expect(mocks.subscribeCfpSubmitterToEsp).toHaveBeenCalledWith({
      submissionId: requestId,
      verifiedAccountEmails: ['owner@example.com'],
    });
    const passed = mocks.subscribeCfpSubmitterToEsp.mock.calls[0][0] as {
      verifiedAccountEmails: string[];
    };
    expect(passed.verifiedAccountEmails).not.toContain('ada@example.com');
  });

  it('passes a case-different proposal email that matches the account (#2309)', async () => {
    const proposal = { ...validProposal, email: 'ADA@Example.com' };
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(proposal),
      REQUEST_NONCE
    );

    await expect(submitCfpProposal('event-1', requestId, proposal)).resolves.toMatchObject({
      success: true,
    });
    await mocks.after.mock.calls[0][0]();
    expect(mocks.subscribeCfpSubmitterToEsp).toHaveBeenCalledWith({
      submissionId: requestId,
      verifiedAccountEmails: ['ada@example.com'],
    });
  });

  it('does not crash when the identity has an email and no verifiedEmails array (#2309)', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'test-mode-attendee',
      email: 'attendee@test-mode.conferenceos.invalid',
      firstName: 'Test',
      lastName: 'Attendee',
      imageUrl: null,
      role: 'attendee',
    });

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toMatchObject({
      success: true,
    });
    await mocks.after.mock.calls[0][0]();
    expect(mocks.subscribeCfpSubmitterToEsp).toHaveBeenCalledWith({
      submissionId: requestId,
      verifiedAccountEmails: ['attendee@test-mode.conferenceos.invalid'],
    });
  });

  it('does not subscribe on a request-id replay (#2309)', async () => {
    mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
    mocks.notifyCfpReceived.mockResolvedValue({
      emailed: false,
      commType: 'CFP_RECEIVED',
      alreadySent: true,
    });

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toMatchObject({
      success: true,
    });
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.subscribeCfpSubmitterToEsp).not.toHaveBeenCalled();
  });

  it('does not subscribe when a concurrent create loses the uniqueness race (#2309)', async () => {
    mocks.cfpSubmissionFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedSubmission());
    mocks.cfpSubmissionCreate.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: 'P2002' })
    );

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toMatchObject({
      success: true,
    });
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.subscribeCfpSubmitterToEsp).not.toHaveBeenCalled();
  });

  it('does not subscribe when the proposal is rejected before a write (#2309)', async () => {
    await expect(
      submitCfpProposal('event-1', requestId, { ...validProposal, talkFormat: 'WEBINAR' })
    ).resolves.toMatchObject({ success: false });
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.subscribeCfpSubmitterToEsp).not.toHaveBeenCalled();
  });
});
