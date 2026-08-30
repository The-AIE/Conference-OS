/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  caseFindUnique: vi.fn(),
  eventFindUnique: vi.fn(),
  queueFindUnique: vi.fn(),
  ensureDefaultSupportQueues: vi.fn(),
  transaction: vi.fn(),
  txAggregate: vi.fn(),
  txCaseUpdate: vi.fn(),
  txAuditCreate: vi.fn(),
}));

vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: mocks.ensureDefaultSupportQueues,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    supportCase: { findUnique: mocks.caseFindUnique },
    event: { findUnique: mocks.eventFindUnique },
    supportQueue: { findUnique: mocks.queueFindUnique },
    $transaction: mocks.transaction,
  },
}));

import {
  SUPPORT_CASE_TRANSFER_EVENT_ACTION,
  transferSupportCaseToEvent,
} from '@/lib/support/transfer-event';

describe('transferSupportCaseToEvent (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.caseFindUnique.mockResolvedValue({
      id: 'case-1',
      eventId: 'evt-src',
      queueId: 'q-src',
      number: 12,
      event: { id: 'evt-src', slug: 'ata-2025' },
    });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt-dst',
      slug: 'ata-2026',
    });
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sponsors-dst' });
    mocks.txAggregate.mockResolvedValue({ _max: { number: 40 } });
    mocks.txCaseUpdate.mockResolvedValue({ id: 'case-1' });
    mocks.txAuditCreate.mockResolvedValue({ id: 'audit-1' });
    mocks.transaction.mockImplementation(
      async (fn: (tx: {
        supportCase: {
          aggregate: typeof mocks.txAggregate;
          update: typeof mocks.txCaseUpdate;
        };
        auditLog: { create: typeof mocks.txAuditCreate };
      }) => Promise<unknown>) =>
        fn({
          supportCase: {
            aggregate: mocks.txAggregate,
            update: mocks.txCaseUpdate,
          },
          auditLog: { create: mocks.txAuditCreate },
        }),
    );
  });

  it('rejects when the destination event does not exist (dual-event auth)', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'missing',
      actorId: 'admin-1',
    });
    expect(result).toEqual({
      ok: false,
      error: 'Destination event not found',
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects when the source case does not exist', async () => {
    mocks.caseFindUnique.mockResolvedValue(null);
    const result = await transferSupportCaseToEvent({
      caseId: 'missing',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
    });
    expect(result.ok).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('retries destination number allocation on P2002 and writes AuditLog', async () => {
    mocks.txAggregate
      .mockResolvedValueOnce({ _max: { number: 40 } })
      .mockResolvedValueOnce({ _max: { number: 41 } });
    mocks.txCaseUpdate
      .mockRejectedValueOnce({ code: 'P2002' })
      .mockResolvedValueOnce({ id: 'case-1' });

    const result = await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
      reason: 'Wrong year',
    });
    expect(result).toEqual({
      ok: true,
      caseId: 'case-1',
      sourceEventSlug: 'ata-2025',
      destinationEventSlug: 'ata-2026',
      destinationNumber: 42,
    });
    expect(mocks.txCaseUpdate).toHaveBeenLastCalledWith({
      where: { id: 'case-1' },
      data: expect.objectContaining({
        eventId: 'evt-dst',
        queueId: 'q-sponsors-dst',
        number: 42,
        subjectKind: null,
        subjectKindKey: null,
        subjectId: null,
      }),
    });
    expect(mocks.txAuditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: 'HUMAN',
        actorId: 'admin-1',
        action: SUPPORT_CASE_TRANSFER_EVENT_ACTION,
        entityType: 'SupportCase',
        entityId: 'case-1',
        diff: {
          sourceEventId: 'evt-src',
          sourceQueueId: 'q-src',
          sourceNumber: 12,
          destinationEventId: 'evt-dst',
          destinationQueueId: 'q-sponsors-dst',
          destinationNumber: 42,
          reason: 'Wrong year',
        },
      }),
    });
  });

  it('does not write CrmDeliverable.eventId (deliverables stay on the source event)', async () => {
    await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
    });
    const updateArg = mocks.txCaseUpdate.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data).not.toHaveProperty('deliverables');
    expect(JSON.stringify(mocks.transaction.mock.calls)).not.toMatch(
      /crmDeliverable/i,
    );
  });

  it('rolls back when the audit write fails mid-transaction', async () => {
    mocks.txAuditCreate.mockRejectedValue(new Error('audit boom'));
    await expect(
      transferSupportCaseToEvent({
        caseId: 'case-1',
        destinationEventId: 'evt-dst',
        actorId: 'admin-1',
      }),
    ).rejects.toThrow('audit boom');
    expect(mocks.txCaseUpdate).toHaveBeenCalled();
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });
});
