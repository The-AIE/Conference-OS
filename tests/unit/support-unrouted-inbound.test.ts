/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  unroutedCreate: vi.fn(),
  unroutedFindUnique: vi.fn(),
  unroutedUpdate: vi.fn(),
  eventFindUnique: vi.fn(),
  queueFindUnique: vi.fn(),
  ensureDefaultSupportQueues: vi.fn(),
  getNewCasePriorityForQueue: vi.fn(),
  resolveCrmLinkForSender: vi.fn(),
  getSiteOrganizationId: vi.fn(),
  transaction: vi.fn(),
  txUnroutedFindUnique: vi.fn(),
  txUnroutedUpdate: vi.fn(),
  txCaseCreate: vi.fn(),
  txAggregate: vi.fn(),
}));

vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: mocks.ensureDefaultSupportQueues,
  getNewCasePriorityForQueue: mocks.getNewCasePriorityForQueue,
}));
vi.mock('@/lib/support/crm-link', () => ({
  resolveCrmLinkForSender: mocks.resolveCrmLinkForSender,
}));
vi.mock('@/lib/crm/contact-spine', () => ({
  getSiteOrganizationId: mocks.getSiteOrganizationId,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    unroutedInboundEmail: {
      create: mocks.unroutedCreate,
      findUnique: mocks.unroutedFindUnique,
      update: mocks.unroutedUpdate,
    },
    event: { findUnique: mocks.eventFindUnique },
    supportQueue: { findUnique: mocks.queueFindUnique },
    $transaction: mocks.transaction,
  },
}));

import {
  allEventsSponsorsCaseWhere,
  holdUnroutedInboundEmail,
  resolveUnroutedInboundToEvent,
  sponsorsInboxEventAccessWhere,
} from '@/lib/support/unrouted-inbound';

const payload = {
  fromEmail: 'rep@sponsor.com',
  fromName: 'Rep',
  toEmails: ['sponsors@allthingsai.org'],
  subject: 'Booth',
  bodyText: 'Hi',
  bodyHtmlSanitized: null,
  messageId: 'mid-1@ex',
  inReplyTo: null,
  referencesHeader: null,
  attachmentsJson: undefined,
  resendEmailId: 're_1',
};

describe('holdUnroutedInboundEmail (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('creates a holding row on fail-closed', async () => {
    mocks.unroutedCreate.mockResolvedValue({ id: 'u1', messageId: 'mid-1@ex' });
    const result = await holdUnroutedInboundEmail({
      fromEmail: 'rep@sponsor.com',
      toEmail: 'sponsors@allthingsai.org',
      subject: 'Booth',
      messageId: 'mid-1@ex',
      reason: 'unroutable_needs_event',
      payload,
    });
    expect(result).toEqual({
      outcome: 'held',
      id: 'u1',
      messageId: 'mid-1@ex',
      reason: 'unroutable_needs_event',
    });
  });

  it('duplicate messageId is idempotent (P2002)', async () => {
    mocks.unroutedCreate.mockRejectedValue({ code: 'P2002' });
    mocks.unroutedFindUnique.mockResolvedValue({
      id: 'u1',
      messageId: 'mid-1@ex',
      resolvedAt: null,
      resolvedCaseId: null,
    });
    const result = await holdUnroutedInboundEmail({
      fromEmail: 'rep@sponsor.com',
      toEmail: 'sponsors@allthingsai.org',
      subject: 'Booth',
      messageId: 'mid-1@ex',
      reason: 'unroutable_needs_event',
      payload,
    });
    expect(result.outcome).toBe('duplicate');
    expect(result.id).toBe('u1');
  });
});

describe('resolveUnroutedInboundToEvent (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.unroutedFindUnique.mockResolvedValue({
      id: 'u1',
      fromEmail: 'rep@sponsor.com',
      toEmail: 'sponsors@allthingsai.org',
      subject: 'Booth',
      messageId: 'mid-1@ex',
      rawPayload: payload,
      reason: 'unroutable_needs_event',
      resolvedAt: null,
      resolvedCaseId: null,
    });
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-1', slug: 'ata' });
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp' });
    mocks.getNewCasePriorityForQueue.mockResolvedValue('HIGH');
    mocks.resolveCrmLinkForSender.mockResolvedValue(null);
    mocks.txUnroutedFindUnique.mockResolvedValue({
      resolvedAt: null,
      resolvedCaseId: null,
    });
    mocks.txAggregate.mockResolvedValue({ _max: { number: 3 } });
    mocks.txCaseCreate.mockResolvedValue({ id: 'case-new', number: 4 });
    mocks.txUnroutedUpdate.mockResolvedValue({});
    mocks.transaction.mockImplementation(
      async (fn: (tx: {
        unroutedInboundEmail: {
          findUnique: typeof mocks.txUnroutedFindUnique;
          update: typeof mocks.txUnroutedUpdate;
        };
        supportCase: {
          aggregate: typeof mocks.txAggregate;
          create: typeof mocks.txCaseCreate;
        };
      }) => Promise<unknown>) =>
        fn({
          unroutedInboundEmail: {
            findUnique: mocks.txUnroutedFindUnique,
            update: mocks.txUnroutedUpdate,
          },
          supportCase: {
            aggregate: mocks.txAggregate,
            create: mocks.txCaseCreate,
          },
        }),
    );
  });

  it('creates a real SupportCase via nextCaseNumber and stamps resolvedCaseId', async () => {
    const result = await resolveUnroutedInboundToEvent({
      unroutedId: 'u1',
      destinationEventId: 'evt-1',
    });
    expect(result).toEqual({
      ok: true,
      caseId: 'case-new',
      caseNumber: 4,
      eventSlug: 'ata',
    });
    expect(mocks.txCaseCreate).toHaveBeenCalled();
    expect(mocks.txUnroutedUpdate).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: expect.objectContaining({
        resolvedCaseId: 'case-new',
      }),
    });
  });
});

describe('sponsors inbox demo-mode filter (#1745)', () => {
  it('mirrors events/page.tsx: demo sessions only see demoMode events', () => {
    expect(sponsorsInboxEventAccessWhere(true)).toEqual({ demoMode: true });
    expect(sponsorsInboxEventAccessWhere(false)).toBeUndefined();
    expect(allEventsSponsorsCaseWhere(true)).toEqual({
      queue: { slug: 'sponsors' },
      event: { demoMode: true },
    });
    expect(allEventsSponsorsCaseWhere(false)).toEqual({
      queue: { slug: 'sponsors' },
      event: undefined,
    });
  });
});
