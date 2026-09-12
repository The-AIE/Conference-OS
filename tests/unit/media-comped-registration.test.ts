/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const ACCESS_TOKEN = '11111111-2222-4333-8444-555555555555';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  applicationFindUnique: vi.fn(),
  applicationUpdateMany: vi.fn(),
  ticketTypeFindUnique: vi.fn(),
  sendEmail: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  notifySlackRegistrationConfirmed: vi.fn(),
  runInventoryTransaction: vi.fn(),
  createRegistrationInInventoryTransaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
  assertNotDemoEventBySlug: vi.fn(),
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlackRegistrationConfirmed,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    mediaRegistration: {
      findUnique: mocks.applicationFindUnique,
      updateMany: mocks.applicationUpdateMany,
    },
    ticketType: { findUnique: mocks.ticketTypeFindUnique },
  },
}));

vi.mock(
  '@/app/(public)/events/[eventSlug]/register/inventory',
  async (importOriginal) => {
    const original = await importOriginal<
      // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
      typeof import('@/app/(public)/events/[eventSlug]/register/inventory')
    >();
    return {
      ...original,
      runInventoryTransaction: mocks.runInventoryTransaction,
      createRegistrationInInventoryTransaction:
        mocks.createRegistrationInInventoryTransaction,
    };
  }
);

import {
  bulkUpdateMediaRegistrationStatus,
  updateMediaRegistrationStatus,
} from '@/app/(public)/events/[eventSlug]/media/actions';
import { TicketInventoryError } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { mediaResourcesPath } from '@/lib/media-resources';
import { DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE } from '@/lib/registrations/existing';

const application = {
  id: 'media_1',
  eventId: 'event_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@outlet.example',
  outlet: 'Analytical Engine Weekly',
  roleTitle: 'Editor',
  portfolioUrl: null,
  coverageIntent: 'Covering the history of computing track.',
  datesAttending: 'All days',
  status: 'SUBMITTED',
  reviewedBy: null,
  reviewNotes: null,
  accessToken: ACCESS_TOKEN,
  revokedAt: null,
  registrationId: null,
  event: { id: 'event_1', name: 'Test Conf', slug: 'test-conf' },
};

const mediaTicket = {
  id: 'ticket-media',
  eventId: 'event_1',
  name: 'Media credential',
  isComped: true,
  price: 0,
};

const fakeTx = {
  mediaRegistration: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  ticketType: {
    findUnique: vi.fn(),
  },
  auditLog: {
    create: vi.fn(),
  },
  $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
  registration: {
    findFirst: vi.fn(),
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  fakeTx.registration.findFirst.mockResolvedValue(null);
  mocks.requireAdmin.mockResolvedValue('admin_user_1');
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.applicationFindUnique.mockResolvedValue(application);
  mocks.ticketTypeFindUnique.mockResolvedValue(mediaTicket);
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.recordActivity.mockResolvedValue({
    ok: true,
    id: 'act_1',
    created: true,
  });
  fakeTx.mediaRegistration.findUnique.mockResolvedValue({
    status: 'SUBMITTED',
  });
  fakeTx.mediaRegistration.updateMany.mockResolvedValue({ count: 1 });
  fakeTx.ticketType.findUnique.mockResolvedValue(mediaTicket);
  fakeTx.auditLog.create.mockResolvedValue({});
  mocks.runInventoryTransaction.mockImplementation((operation) =>
    operation(fakeTx)
  );
  mocks.createRegistrationInInventoryTransaction.mockResolvedValue({
    id: 'reg-1',
    qrCode: 'qr_media_1',
  });
});

describe('media approval — comped registration (#792)', () => {
  it('creates a CONFIRMED media-credential registration inside the inventory transaction', async () => {
    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      'Looks solid',
      'ticket-media'
    );

    expect(result.success).toBe(true);
    expect(mocks.runInventoryTransaction).toHaveBeenCalledTimes(1);
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).toHaveBeenCalledWith(
      fakeTx,
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event_1',
          ticketTypeId: 'ticket-media',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@outlet.example',
          organization: 'Analytical Engine Weekly',
          isMediaCredential: true,
          status: 'CONFIRMED',
        }),
      })
    );
    const createArg =
      mocks.createRegistrationInInventoryTransaction.mock.calls[0]?.[1];
    expect(createArg.data.clerkUserId).toMatch(/^media_/);
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenCalledWith({
      where: { id: 'media_1', status: 'SUBMITTED' },
      data: expect.objectContaining({
        status: 'APPROVED',
        reviewedBy: 'admin_user_1',
        registrationId: 'reg-1',
      }),
    });
    expect(fakeTx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'media.approve',
        entityType: 'MediaRegistration',
        entityId: 'media_1',
        diff: expect.objectContaining({
          status: 'APPROVED',
          approvedTicketTypeId: 'ticket-media',
          registrationId: 'reg-1',
        }),
      }),
    });
    expect(mocks.applicationUpdateMany).not.toHaveBeenCalled();
  });

  it('puts the tokenized resources URL and QR in the approval email', async () => {
    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result).toEqual({ success: true, emailSent: true });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const html = String(mocks.sendEmail.mock.calls[0]?.[0]?.html ?? '');
    const resourcesPath = mediaResourcesPath('test-conf', ACCESS_TOKEN);
    expect(html).toContain(resourcesPath);
    expect(html).toContain(ACCESS_TOKEN);
    expect(html).toContain('qr_media_1');
  });

  it('rejects a concurrent double-approve of the same application (re-checked inside the transaction)', async () => {
    fakeTx.mediaRegistration.findUnique.mockResolvedValue({
      status: 'APPROVED',
    });

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('already approved');
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
    expect(fakeTx.mediaRegistration.updateMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('two near-simultaneous approve calls only ever create one registration', async () => {
    fakeTx.mediaRegistration.findUnique
      .mockResolvedValueOnce({ status: 'SUBMITTED' })
      .mockResolvedValueOnce({ status: 'APPROVED' });

    const [first, second] = await Promise.all([
      updateMediaRegistrationStatus(
        'media_1',
        'APPROVED',
        null,
        'ticket-media'
      ),
      updateMediaRegistrationStatus(
        'media_1',
        'APPROVED',
        null,
        'ticket-media'
      ),
    ]);

    const results = [first, second];
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toHaveLength(1);
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).toHaveBeenCalledTimes(1);
  });

  it('rejects approval against a paid (non-comped) ticket type without creating a registration', async () => {
    mocks.ticketTypeFindUnique.mockResolvedValue({
      ...mediaTicket,
      isComped: false,
      price: 15000,
      name: 'General admission',
    });

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/comped/i);
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects approval when the ticket is sold out, without flipping the application', async () => {
    mocks.createRegistrationInInventoryTransaction.mockRejectedValue(
      new TicketInventoryError(
        'TICKET_SOLD_OUT',
        '"Media credential" is sold out'
      )
    );

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('no availability left');
    expect(fakeTx.mediaRegistration.updateMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('denial sends a decline email and creates no registration', async () => {
    mocks.applicationUpdateMany.mockResolvedValue({ count: 1 });

    const result = await updateMediaRegistrationStatus('media_1', 'DENIED');

    expect(result).toEqual({ success: true, emailSent: true });
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
    expect(mocks.applicationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'media_1', status: 'SUBMITTED' },
      data: expect.objectContaining({ status: 'DENIED' }),
    });
    const html = String(mocks.sendEmail.mock.calls[0]?.[0]?.html ?? '');
    expect(html).toMatch(/not able to approve/i);
    expect(html).not.toContain(ACCESS_TOKEN);
  });

  it('does not undo the committed registration when the approval email fails', async () => {
    mocks.sendEmail.mockResolvedValueOnce({
      success: false,
      error: 'Email delivery failed',
      code: 'ERR_EMAIL_002',
    });

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result).toEqual({ success: true, emailSent: false });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@outlet.example',
        subject: 'Media credentials approved: Test Conf',
      })
    );
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenCalledWith({
      where: { id: 'media_1', status: 'SUBMITTED' },
      data: expect.objectContaining({
        status: 'APPROVED',
        registrationId: 'reg-1',
      }),
    });
    expect(mocks.createRegistrationInInventoryTransaction).toHaveBeenCalled();
    expect(mocks.applicationUpdateMany).not.toHaveBeenCalled();
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenCalledTimes(1);
  });

  it('bulk approve reports emailFailedCount honestly on the real approve path', async () => {
    stubTwoSubmittedApplications();
    mocks.sendEmail
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({
        success: false,
        error: 'boom',
        code: 'ERR_EMAIL_002',
      });

    const result = await bulkUpdateMediaRegistrationStatus(
      ['media_1', 'media_2'],
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(2);
    expect(result.emailFailedCount).toBe(1);
    expect(mocks.createRegistrationInInventoryTransaction).toHaveBeenCalledTimes(
      2
    );
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenCalledTimes(2);
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'media_1', status: 'SUBMITTED' },
        data: expect.objectContaining({
          status: 'APPROVED',
          registrationId: 'reg-1',
        }),
      })
    );
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: 'media_2', status: 'SUBMITTED' },
        data: expect.objectContaining({ status: 'APPROVED' }),
      })
    );
  });

  it('bulk approve reports emailFailedCount 0 when every approval email succeeds', async () => {
    stubTwoSubmittedApplications();
    mocks.sendEmail.mockResolvedValue({ success: true });

    const result = await bulkUpdateMediaRegistrationStatus(
      ['media_1', 'media_2'],
      'APPROVED',
      null,
      'ticket-media'
    );

    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(2);
    expect(result.emailFailedCount).toBe(0);
    expect(mocks.createRegistrationInInventoryTransaction).toHaveBeenCalledTimes(
      2
    );
    expect(fakeTx.mediaRegistration.updateMany).toHaveBeenCalledTimes(2);
  });
});

type ApplicationRow = typeof application;

function stubTwoSubmittedApplications() {
  const byId: Record<string, ApplicationRow> = {
    media_1: application,
    media_2: {
      ...application,
      id: 'media_2',
      email: 'grace@outlet.example',
    },
  };
  mocks.applicationFindUnique.mockImplementation(
    (args: { where: { id: string } }) =>
      Promise.resolve(byId[args.where.id] ?? null)
  );
  fakeTx.mediaRegistration.findUnique.mockImplementation(
    (args: { where: { id: string } }) =>
      Promise.resolve(byId[args.where.id] ? { status: 'SUBMITTED' } : null)
  );
}

describe('media approval — duplicate registration guard (#2001)', () => {
  it('blocks approval when the applicant already has an active registration on this email', async () => {
    fakeTx.registration.findFirst.mockResolvedValue({
      id: 'reg-existing',
      clerkUserId: null,
      status: 'CONFIRMED',
    });

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      'Looks solid',
      'ticket-media'
    );

    expect(result).toMatchObject({
      success: false,
      error: DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE,
    });
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
    expect(fakeTx.mediaRegistration.updateMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
