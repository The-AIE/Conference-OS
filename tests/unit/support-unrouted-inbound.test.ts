/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  unroutedCreate: vi.fn(),
  unroutedFindUnique: vi.fn(),
  unroutedUpdate: vi.fn(),
  unroutedUpdateMany: vi.fn(),
  eventFindUnique: vi.fn(),
  queueFindUnique: vi.fn(),
  ensureDefaultSupportQueues: vi.fn(),
  getNewCasePriorityForQueue: vi.fn(),
  resolveCrmLinkForSender: vi.fn(),
  getSiteOrganizationId: vi.fn(),
  aggregate: vi.fn(),
  caseCreate: vi.fn(),
  transaction: vi.fn(),
  txUnroutedUpdateMany: vi.fn(),
  txUnroutedUpdate: vi.fn(),
  txAggregate: vi.fn(),
  txCaseCreate: vi.fn(),
  messageFindUnique: vi.fn(),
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
      updateMany: mocks.unroutedUpdateMany,
    },
    event: { findUnique: mocks.eventFindUnique },
    supportQueue: { findUnique: mocks.queueFindUnique },
    supportCase: {
      aggregate: mocks.aggregate,
      create: mocks.caseCreate,
    },
    supportCaseMessage: {
      findUnique: mocks.messageFindUnique,
    },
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
  fromEmail: 'rep@sponsor.example',
  fromName: 'Rep',
  toEmails: ['sponsors@example.org'],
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
      fromEmail: 'rep@sponsor.example',
      toEmail: 'sponsors@example.org',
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
      fromEmail: 'rep@sponsor.example',
      toEmail: 'sponsors@example.org',
      subject: 'Booth',
      messageId: 'mid-1@ex',
      reason: 'unroutable_needs_event',
      payload,
    });
    expect(result.outcome).toBe('duplicate');
    expect(result.id).toBe('u1');
  });
});

function txClient() {
  return {
    unroutedInboundEmail: {
      updateMany: mocks.txUnroutedUpdateMany,
      update: mocks.txUnroutedUpdate,
    },
    supportCase: {
      aggregate: mocks.txAggregate,
      create: mocks.txCaseCreate,
    },
  };
}

describe('resolveUnroutedInboundToEvent (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.unroutedFindUnique.mockResolvedValue({
      id: 'u1',
      fromEmail: 'rep@sponsor.example',
      toEmail: 'sponsors@example.org',
      subject: 'Booth',
      messageId: 'mid-1@ex',
      rawPayload: payload,
      reason: 'unroutable_needs_event',
      resolvedAt: null,
      resolvedCaseId: null,
    });
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-1', slug: 'example-conf' });
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp' });
    mocks.getNewCasePriorityForQueue.mockResolvedValue('HIGH');
    mocks.resolveCrmLinkForSender.mockResolvedValue(null);
    mocks.txUnroutedUpdateMany.mockResolvedValue({ count: 1 });
    mocks.txAggregate.mockResolvedValue({ _max: { number: 3 } });
    mocks.txCaseCreate.mockResolvedValue({ id: 'case-new', number: 4 });
    mocks.txUnroutedUpdate.mockResolvedValue({});
    mocks.messageFindUnique.mockResolvedValue(null);
    mocks.transaction.mockImplementation(
      async (fn: (tx: ReturnType<typeof txClient>) => Promise<unknown>) =>
        fn(txClient()),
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
      eventSlug: 'example-conf',
    });
    expect(mocks.txUnroutedUpdateMany).toHaveBeenCalledWith({
      where: { id: 'u1', resolvedAt: null, resolvedCaseId: null },
      data: { resolvedAt: expect.any(Date) },
    });
    expect(mocks.txCaseCreate).toHaveBeenCalled();
    expect(mocks.txUnroutedUpdate).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: expect.objectContaining({
        resolvedCaseId: 'case-new',
      }),
    });
    expect(mocks.unroutedUpdateMany).not.toHaveBeenCalled();
    expect(mocks.unroutedUpdate).not.toHaveBeenCalled();
  });

  it('retries the whole claim+create+link transaction on case-number P2002', async () => {
    mocks.txAggregate
      .mockResolvedValueOnce({ _max: { number: 3 } })
      .mockResolvedValueOnce({ _max: { number: 4 } });
    mocks.txCaseCreate
      .mockRejectedValueOnce({ code: 'P2002', meta: { target: ['eventId', 'number'] } })
      .mockResolvedValueOnce({ id: 'case-new', number: 5 });

    const result = await resolveUnroutedInboundToEvent({
      unroutedId: 'u1',
      destinationEventId: 'evt-1',
    });
    expect(result).toEqual({
      ok: true,
      caseId: 'case-new',
      caseNumber: 5,
      eventSlug: 'example-conf',
    });
    // Fresh transaction per attempt so a P2002 cannot poison the retry.
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.txUnroutedUpdateMany).toHaveBeenCalledTimes(2);
    expect(mocks.txCaseCreate).toHaveBeenCalledTimes(2);
    expect(mocks.txUnroutedUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.unroutedUpdateMany).not.toHaveBeenCalled();
  });

  it('runs claim, case create, and resolvedCaseId link inside one transaction attempt', async () => {
    const ops: string[] = [];
    mocks.transaction.mockImplementation(
      async (fn: (tx: {
        unroutedInboundEmail: {
          updateMany: (args: unknown) => Promise<{ count: number }>;
          update: (args: { data: { resolvedCaseId: string } }) => Promise<unknown>;
        };
        supportCase: {
          aggregate: () => Promise<{ _max: { number: number } }>;
          create: () => Promise<{ id: string; number: number }>;
        };
      }) => Promise<unknown>) =>
        fn({
          unroutedInboundEmail: {
            updateMany: async () => {
              ops.push('claim');
              return { count: 1 };
            },
            update: async (args) => {
              ops.push('link');
              expect(args.data.resolvedCaseId).toBe('case-new');
              return {};
            },
          },
          supportCase: {
            aggregate: async () => {
              ops.push('number');
              return { _max: { number: 3 } };
            },
            create: async () => {
              ops.push('create');
              return { id: 'case-new', number: 4 };
            },
          },
        }),
    );

    const result = await resolveUnroutedInboundToEvent({
      unroutedId: 'u1',
      destinationEventId: 'evt-1',
    });
    expect(result.ok).toBe(true);
    expect(ops).toEqual(['claim', 'number', 'create', 'link']);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });

  it('fails closed on a committed message-id duplicate without unclaiming outside the txn', async () => {
    mocks.txCaseCreate.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['messageId'] },
    });
    mocks.messageFindUnique.mockResolvedValue({ id: 'msg-1' });

    const result = await resolveUnroutedInboundToEvent({
      unroutedId: 'u1',
      destinationEventId: 'evt-1',
    });
    expect(result).toEqual({
      ok: false,
      error: 'Duplicate message already stored as a case',
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.unroutedUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects when another promotion already claimed the held row', async () => {
    mocks.txUnroutedUpdateMany.mockResolvedValue({ count: 0 });
    const result = await resolveUnroutedInboundToEvent({
      unroutedId: 'u1',
      destinationEventId: 'evt-1',
    });
    expect(result).toEqual({
      ok: false,
      error: 'Already assigned to an event',
    });
    expect(mocks.txCaseCreate).not.toHaveBeenCalled();
  });
});

describe('sponsors inbox demo-mode filter (#1745)', () => {
  it('mirrors events/page.tsx: demo sessions only see demoMode events', () => {
    expect(sponsorsInboxEventAccessWhere(true)).toEqual({ AND: [publicEventListingWhere(), { demoMode: true }] });
    expect(sponsorsInboxEventAccessWhere(false)).toBeUndefined();
    expect(allEventsSponsorsCaseWhere(true)).toEqual({
      queue: { slug: 'sponsors' },
      event: { AND: [publicEventListingWhere(), { demoMode: true }] },
    });
    expect(allEventsSponsorsCaseWhere(false)).toEqual({
      queue: { slug: 'sponsors' },
      event: undefined,
    });
  });
});
