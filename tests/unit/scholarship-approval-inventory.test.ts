/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  applicationFindUnique: vi.fn(),
  applicationUpdate: vi.fn(),
  ticketTypeFindUnique: vi.fn(),
  sendEmail: vi.fn(),
  notifySlackRegistrationConfirmed: vi.fn(),
  runInventoryTransaction: vi.fn(),
  createRegistrationInInventoryTransaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: vi.fn(),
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
    scholarshipApplication: {
      findUnique: mocks.applicationFindUnique,
      update: mocks.applicationUpdate,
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
  setScholarshipAffiliateOrganization,
  updateScholarshipStatus,
} from '@/app/(public)/events/[eventSlug]/scholarships/actions';
import { DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE } from '@/lib/registrations/existing';
import { TicketInventoryError } from '@/app/(public)/events/[eventSlug]/register/inventory';

const application = {
  id: 'app-1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  organization: 'Analytical Engines Inc',
  eventId: 'event-1',
  status: 'PENDING',
  affiliateOrganizationId: null,
  affiliateOrganization: null,
  event: { id: 'event-1', name: 'Test Conf' },
};

const fakeTx = {
  scholarshipApplication: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  affiliateOrganization: {
    findFirst: vi.fn(),
  },
  eventSponsor: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
  },
  sponsorCompTicket: {
    findMany: vi.fn(),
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
  mocks.applicationFindUnique.mockResolvedValue(application);
  mocks.ticketTypeFindUnique.mockResolvedValue({
    id: 'ticket-1',
    eventId: 'event-1',
    name: 'General admission',
  });
  mocks.applicationUpdate.mockResolvedValue({});
  mocks.sendEmail.mockResolvedValue(undefined);
  fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
    status: 'PENDING',
    affiliateOrganizationId: null,
  });
  fakeTx.scholarshipApplication.count.mockResolvedValue(0);
  fakeTx.scholarshipApplication.findMany.mockResolvedValue([]);
  fakeTx.scholarshipApplication.update.mockResolvedValue({});
  fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
    id: 'org-1',
    eventId: 'event-1',
    notes: null,
    quota: 2,
    name: 'Acme Partners',
  });
  fakeTx.eventSponsor.findFirst.mockResolvedValue(null);
  fakeTx.eventSponsor.findUnique.mockResolvedValue(null);
  fakeTx.sponsorCompTicket.findMany.mockResolvedValue([]);
  fakeTx.auditLog.create.mockResolvedValue({});
  mocks.runInventoryTransaction.mockImplementation((operation) =>
    operation(fakeTx)
  );
});

describe('scholarship approval — atomic inventory enforcement (#495)', () => {
  it('creates the registration inside the same serializable transaction the check runs in', async () => {
    mocks.createRegistrationInInventoryTransaction.mockResolvedValue({
      id: 'reg-1',
    });

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(true);
    expect(mocks.runInventoryTransaction).toHaveBeenCalledTimes(1);
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).toHaveBeenCalledWith(
      fakeTx,
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          isScholarship: true,
          status: 'CONFIRMED',
        }),
      })
    );
    expect(fakeTx.scholarshipApplication.update).toHaveBeenCalledWith({
      where: { id: 'app-1' },
      data: {
        status: 'APPROVED',
        approvedTicketTypeId: 'ticket-1',
        registrationId: 'reg-1',
      },
    });
    // The status write must happen via the transaction client, never the
    // top-level prisma client — a write outside the transaction would
    // reopen the same race the transaction exists to close.
    expect(mocks.applicationUpdate).not.toHaveBeenCalled();
    // #498 — privileged approval leaves an audit trail inside the same tx
    expect(fakeTx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: 'HUMAN',
        actorId: 'admin_user_1',
        action: 'scholarship.approve',
        entityType: 'ScholarshipApplication',
        entityId: 'app-1',
        diff: expect.objectContaining({
          status: 'APPROVED',
          approvedTicketTypeId: 'ticket-1',
          registrationId: 'reg-1',
          affiliateOrganizationId: null,
        }),
      }),
    });
  });

  it('rejects approval when the transaction reports the ticket is sold out, without approving the application', async () => {
    mocks.createRegistrationInInventoryTransaction.mockRejectedValue(
      new TicketInventoryError('TICKET_SOLD_OUT', '"General admission" is sold out')
    );

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('no availability left');
    expect(fakeTx.scholarshipApplication.update).not.toHaveBeenCalled();
    expect(fakeTx.auditLog.create).not.toHaveBeenCalled();
    expect(mocks.applicationUpdate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects a concurrent double-approve of the same application (re-checked inside the transaction)', async () => {
    // Simulates two concurrent approval calls for the same application: the
    // outer findUnique (before the transaction) still sees PENDING, but by
    // the time this transaction runs, another transaction already flipped
    // it to APPROVED.
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      status: 'APPROVED',
      affiliateOrganizationId: null,
    });

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('already approved');
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
    expect(fakeTx.scholarshipApplication.update).not.toHaveBeenCalled();
  });

  it('rejects approval when the affiliate org quota is exhausted, checked inside the same transaction', async () => {
    mocks.applicationFindUnique.mockResolvedValue({
      ...application,
      affiliateOrganizationId: 'org-1',
      affiliateOrganization: { id: 'org-1', name: 'Acme Partners', quota: 2 },
    });
    fakeTx.scholarshipApplication.count.mockResolvedValue(2);
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      status: 'PENDING',
      affiliateOrganizationId: 'org-1',
    });

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Acme Partners has used its full quota');
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
    expect(fakeTx.scholarshipApplication.update).not.toHaveBeenCalled();
    expect(mocks.applicationUpdate).not.toHaveBeenCalled();
  });

  it('counts issued community-partner passes against the same scholarship quota', async () => {
    const notes =
      '[cos:communityPartner affiliateOrgId=org-1 eventSponsorId=es-1]';
    mocks.applicationFindUnique.mockResolvedValue({
      ...application,
      affiliateOrganizationId: 'org-1',
      affiliateOrganization: {
        id: 'org-1',
        name: 'Acme Partners',
        quota: 2,
        notes,
      },
    });
    fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
      id: 'org-1',
      eventId: 'event-1',
      name: 'Acme Partners',
      quota: 2,
      notes,
    });
    fakeTx.eventSponsor.findFirst.mockResolvedValue({
      id: 'es-1',
      eventId: 'event-1',
      notes,
      customBenefits: null,
      tier: { ticketsIncluded: 0 },
      compTickets: [{ id: 'seat-1', status: 'ALLOCATED' }],
    });
    fakeTx.sponsorCompTicket.findMany.mockResolvedValue([
      { id: 'seat-1', status: 'ALLOCATED' },
    ]);
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      status: 'PENDING',
      affiliateOrganizationId: 'org-1',
    });
    fakeTx.scholarshipApplication.findMany.mockResolvedValue([
      { id: 'app-approved', registrationId: 'reg-approved' },
    ]);

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Acme Partners has used its full quota (2)');
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
  });

  it('rejects approval when the community partner organization link is one-way', async () => {
    mocks.applicationFindUnique.mockResolvedValue({
      ...application,
      affiliateOrganizationId: 'org-1',
      affiliateOrganization: {
        id: 'org-1',
        name: 'Acme Partners',
        quota: 2,
        notes: '[cos:communityPartner affiliateOrgId=org-1 eventSponsorId=es-1]',
      },
    });
    fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
      id: 'org-1',
      eventId: 'event-1',
      name: 'Acme Partners',
      quota: 2,
      notes: '[cos:communityPartner affiliateOrgId=org-1 eventSponsorId=es-1]',
    });
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      status: 'PENDING',
      affiliateOrganizationId: 'org-1',
    });
    fakeTx.eventSponsor.findFirst.mockResolvedValue({
      id: 'es-1',
      eventId: 'event-1',
      notes: '[cos:communityPartner eventSponsorId=es-1]',
      customBenefits: null,
      tier: { ticketsIncluded: 0 },
      compTickets: [],
    });

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain(
      'Community partner organization link is invalid for this event.'
    );
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
  });

  it('budget-checks the affiliate organization attached inside the approval transaction', async () => {
    mocks.applicationFindUnique.mockResolvedValue({
      ...application,
      affiliateOrganizationId: null,
      affiliateOrganization: null,
    });
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      status: 'PENDING',
      affiliateOrganizationId: 'org-1',
    });
    fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
      id: 'org-1',
      eventId: 'event-1',
      notes: null,
      quota: 1,
      name: 'Acme Partners',
    });
    fakeTx.scholarshipApplication.count.mockResolvedValue(1);

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Acme Partners has used its full quota (1)');
    expect(
      mocks.createRegistrationInInventoryTransaction
    ).not.toHaveBeenCalled();
  });

  it('records the in-transaction affiliate organization on the approval audit', async () => {
    mocks.createRegistrationInInventoryTransaction.mockResolvedValue({
      id: 'reg-1',
    });
    mocks.applicationFindUnique.mockResolvedValue({
      ...application,
      affiliateOrganizationId: null,
      affiliateOrganization: null,
    });
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      status: 'PENDING',
      affiliateOrganizationId: 'org-1',
    });
    fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
      id: 'org-1',
      eventId: 'event-1',
      notes: null,
      quota: 2,
      name: 'Acme Partners',
    });
    fakeTx.scholarshipApplication.count.mockResolvedValue(0);

    const result = await updateScholarshipStatus(
      'app-1',
      'APPROVED',
      undefined,
      'ticket-1'
    );

    expect(result.success).toBe(true);
    expect(fakeTx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        diff: expect.objectContaining({
          affiliateOrganizationId: 'org-1',
        }),
      }),
    });
  });
});

describe('scholarship affiliate reassignment budget (#822)', () => {
  it('rejects attaching an approved application when the partner budget is already full', async () => {
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      eventId: 'event-1',
      status: 'APPROVED',
      affiliateOrganizationId: null,
    });
    fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
      id: 'org-1',
      eventId: 'event-1',
      notes: null,
      quota: 1,
      name: 'Acme Partners',
    });
    fakeTx.scholarshipApplication.count.mockResolvedValue(1);

    const result = await setScholarshipAffiliateOrganization('event-1', 'app-1', 'org-1');

    expect(result.success).toBe(false);
    expect(result.error).toContain('Acme Partners has used its full quota (1)');
    expect(fakeTx.scholarshipApplication.updateMany).not.toHaveBeenCalled();
  });

  it('allows attaching a pending application without consuming the partner budget', async () => {
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      eventId: 'event-1',
      status: 'PENDING',
      affiliateOrganizationId: null,
    });
    fakeTx.scholarshipApplication.count.mockResolvedValue(1);
    fakeTx.scholarshipApplication.updateMany.mockResolvedValue({ count: 1 });

    const result = await setScholarshipAffiliateOrganization('event-1', 'app-1', 'org-1');

    expect(result).toEqual({ success: true });
    expect(fakeTx.scholarshipApplication.findFirst).toHaveBeenCalledWith({
      where: { id: 'app-1', eventId: 'event-1' },
      select: {
        eventId: true,
        status: true,
        affiliateOrganizationId: true,
        registrationId: true,
        registration: { select: { status: true } },
      },
    });
    expect(fakeTx.scholarshipApplication.updateMany).toHaveBeenCalledWith({
      where: { id: 'app-1', eventId: 'event-1' },
      data: { affiliateOrganizationId: 'org-1' },
    });
  });

  it('rejects attaching a live scholarship ticket after the application left APPROVED', async () => {
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue({
      eventId: 'event-1',
      status: 'DENIED',
      affiliateOrganizationId: null,
      registrationId: 'reg-live',
      registration: { status: 'CONFIRMED' },
    });
    fakeTx.affiliateOrganization.findFirst.mockResolvedValue({
      id: 'org-1',
      eventId: 'event-1',
      notes: null,
      quota: 1,
      name: 'Acme Partners',
    });
    fakeTx.scholarshipApplication.count.mockResolvedValue(1);

    const result = await setScholarshipAffiliateOrganization('event-1', 'app-1', 'org-1');

    expect(result.success).toBe(false);
    expect(result.error).toContain('Acme Partners has used its full quota (1)');
    expect(fakeTx.scholarshipApplication.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an application that is not on the requested event', async () => {
    fakeTx.scholarshipApplication.findFirst.mockResolvedValue(null);

    const result = await setScholarshipAffiliateOrganization('event-1', 'app-other', 'org-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Application not found');
    expect(fakeTx.scholarshipApplication.updateMany).not.toHaveBeenCalled();
  });
});

describe('scholarship approval — duplicate registration guard (#2001)', () => {
  it('blocks approval when the applicant already has an active registration on this email', async () => {
    fakeTx.registration.findFirst.mockResolvedValue({
      id: 'reg-existing',
      clerkUserId: null,
      status: 'CONFIRMED',
    });

    const result = await updateScholarshipStatus('app-1', 'APPROVED', undefined, 'ticket-1');

    expect(result).toMatchObject({
      success: false,
      error: DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE,
    });
    expect(fakeTx.registration.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: 'event-1',
          id: { in: ['email-match'] },
        }),
      })
    );
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
    expect(fakeTx.scholarshipApplication.update).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
