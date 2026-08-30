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
  txCaseFindUnique: vi.fn(),
  txAggregate: vi.fn(),
  txCaseUpdateMany: vi.fn(),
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

const SOURCE = {
  id: 'case-1',
  eventId: 'evt-src',
  queueId: 'q-src',
  number: 12,
  event: { id: 'evt-src', slug: 'ata-2025' },
};

const EXPECTED = {
  expectedEventId: SOURCE.eventId,
  expectedQueueId: SOURCE.queueId,
  expectedNumber: SOURCE.number,
};

function txClient() {
  return {
    supportCase: {
      findUnique: mocks.txCaseFindUnique,
      aggregate: mocks.txAggregate,
      updateMany: mocks.txCaseUpdateMany,
    },
    auditLog: { create: mocks.txAuditCreate },
  };
}

describe('transferSupportCaseToEvent (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.caseFindUnique.mockResolvedValue({
      id: SOURCE.id,
    });
    mocks.eventFindUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id === 'evt-dst') {
          return { id: 'evt-dst', slug: 'ata-2026' };
        }
        if (args.where.id === 'evt-src') {
          return { id: 'evt-src', slug: 'ata-2025' };
        }
        return null;
      },
    );
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sponsors-dst' });
    mocks.txCaseFindUnique.mockResolvedValue(SOURCE);
    mocks.txAggregate.mockResolvedValue({ _max: { number: 40 } });
    mocks.txCaseUpdateMany.mockResolvedValue({ count: 1 });
    mocks.txAuditCreate.mockResolvedValue({ id: 'audit-1' });
    mocks.transaction.mockImplementation(async (fn: (tx: ReturnType<typeof txClient>) => Promise<unknown>) =>
      fn(txClient()),
    );
  });

  it('rejects when the destination event does not exist (dual-event auth)', async () => {
    const result = await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'missing',
      actorId: 'admin-1',
      ...EXPECTED,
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
      ...EXPECTED,
    });
    expect(result.ok).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('retries destination number allocation as a new transaction on P2002', async () => {
    mocks.txAggregate
      .mockResolvedValueOnce({ _max: { number: 40 } })
      .mockResolvedValueOnce({ _max: { number: 41 } });
    mocks.txCaseUpdateMany
      .mockRejectedValueOnce({ code: 'P2002' })
      .mockResolvedValueOnce({ count: 1 });

    const result = await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
      reason: 'Wrong year',
      ...EXPECTED,
    });
    expect(result).toEqual({
      ok: true,
      caseId: 'case-1',
      sourceEventSlug: 'ata-2025',
      destinationEventSlug: 'ata-2026',
      destinationNumber: 42,
    });
    // P2002 aborts the first transaction; retry starts a second one.
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.txCaseUpdateMany).toHaveBeenLastCalledWith({
      where: {
        id: 'case-1',
        eventId: 'evt-src',
        queueId: 'q-src',
        number: 12,
      },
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

  it('rejects when a concurrent transfer already won the compare-and-set', async () => {
    mocks.txCaseUpdateMany.mockResolvedValue({ count: 0 });
    const result = await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
      ...EXPECTED,
    });
    expect(result).toEqual({
      ok: false,
      error: 'Case was transferred by another request',
    });
    expect(mocks.txAuditCreate).not.toHaveBeenCalled();
  });

  it('CAS uses the caller expected source even if a concurrent transfer already landed', async () => {
    // Fresh state is now event B (another request already moved S → B).
    // The CAS must still target the caller's originally observed S, so it
    // fails closed instead of adopting B as the new expected source and
    // transferring B → C.
    mocks.caseFindUnique.mockResolvedValue({ id: 'case-1' });
    mocks.txCaseFindUnique.mockResolvedValue({
      id: 'case-1',
      eventId: 'evt-B',
      queueId: 'q-B',
      number: 99,
      event: { id: 'evt-B', slug: 'ata-other' },
    });
    mocks.txCaseUpdateMany.mockResolvedValue({ count: 0 });

    const result = await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
      expectedEventId: 'evt-src',
      expectedQueueId: 'q-src',
      expectedNumber: 12,
    });
    expect(result).toEqual({
      ok: false,
      error: 'Case was transferred by another request',
    });
    expect(mocks.txCaseUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'case-1',
        eventId: 'evt-src',
        queueId: 'q-src',
        number: 12,
      },
      data: expect.anything(),
    });
    expect(mocks.txCaseFindUnique).not.toHaveBeenCalled();
  });

  it('does not write CrmDeliverable.eventId (deliverables stay on the source event)', async () => {
    await transferSupportCaseToEvent({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
      ...EXPECTED,
    });
    const updateArg = mocks.txCaseUpdateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data).not.toHaveProperty('deliverables');
    expect(JSON.stringify(mocks.transaction.mock.calls)).not.toMatch(
      /crmDeliverable/i,
    );
  });

  it('rolls back the case row when the audit write fails mid-transaction', async () => {
    const caseRow = {
      id: 'case-1',
      eventId: 'evt-src',
      queueId: 'q-src',
      number: 12,
      event: { id: 'evt-src', slug: 'ata-2025' },
    };
    mocks.transaction.mockImplementation(async (fn: (tx: {
      supportCase: {
        findUnique: (args: unknown) => Promise<typeof caseRow>;
        aggregate: typeof mocks.txAggregate;
        updateMany: (args: {
          where: {
            id: string;
            eventId: string;
            queueId: string;
            number: number;
          };
          data: Record<string, unknown>;
        }) => Promise<{ count: number }>;
      };
      auditLog: { create: () => Promise<never> };
    }) => Promise<unknown>) => {
      const snapshot = {
        eventId: caseRow.eventId,
        queueId: caseRow.queueId,
        number: caseRow.number,
      };
      try {
        return await fn({
          supportCase: {
            findUnique: async () => caseRow,
            aggregate: mocks.txAggregate,
            updateMany: async (args) => {
              if (
                caseRow.id === args.where.id &&
                caseRow.eventId === args.where.eventId &&
                caseRow.queueId === args.where.queueId &&
                caseRow.number === args.where.number
              ) {
                Object.assign(caseRow, args.data);
                return { count: 1 };
              }
              return { count: 0 };
            },
          },
          auditLog: {
            create: async () => {
              throw new Error('audit boom');
            },
          },
        });
      } catch (err) {
        caseRow.eventId = snapshot.eventId;
        caseRow.queueId = snapshot.queueId;
        caseRow.number = snapshot.number;
        throw err;
      }
    });

    await expect(
      transferSupportCaseToEvent({
        caseId: 'case-1',
        destinationEventId: 'evt-dst',
        actorId: 'admin-1',
        ...EXPECTED,
      }),
    ).rejects.toThrow('audit boom');
    expect(caseRow).toMatchObject({
      eventId: 'evt-src',
      queueId: 'q-src',
      number: 12,
    });
  });
});
