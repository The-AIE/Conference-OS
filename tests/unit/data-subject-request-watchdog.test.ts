/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  appError: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/inngest/client', () => ({
  inngest: {
    createFunction: vi.fn((_config: unknown, handler: unknown) => ({
      config: _config,
      handler,
    })),
  },
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => logMocks,
  redactEmail: (email: string) => {
    const at = email.lastIndexOf('@');
    return at > 0 ? `***@${email.slice(at + 1)}` : '[invalid]';
  },
}));

import {
  DSAR_STALE_PROCESSING_MS,
  DSAR_WATCHDOG_CRON_ID,
  flagStaleProcessingDataSubjectRequests,
  type DsarWatchdogDb,
  type StaleDataSubjectRequest,
} from '@/inngest/data-subject-request-watchdog';

import { subjectLedgerKey } from '@/lib/data-subject-rights/alias';

afterEach(() => vi.unstubAllEnvs());

const NOW = new Date('2026-08-29T12:00:00.000Z');

function makeRow(
  overrides: Partial<StaleDataSubjectRequest> & { id: string }
): StaleDataSubjectRequest {
  return {
    type: 'ERASURE',
    status: 'PROCESSING',
    subjectEmail: 'ada@example.com',
    requestedAt: new Date(NOW.getTime() - DSAR_STALE_PROCESSING_MS - 60_000),
    updatedAt: new Date(NOW.getTime() - DSAR_STALE_PROCESSING_MS - 60_000),
    ...overrides,
  };
}

type FindManyArgs = {
  where: unknown;
  select: unknown;
  orderBy: unknown;
};
type UpdateManyArgs = { where: unknown; data: unknown };
type AuditCreateArgs = { data: unknown };

function makeDb(rows: StaleDataSubjectRequest[]) {
  const findMany = vi.fn<(args: FindManyArgs) => Promise<StaleDataSubjectRequest[]>>(
    async () => rows
  );
  const updateMany = vi.fn<(args: UpdateManyArgs) => Promise<{ count: number }>>(
    async () => ({ count: 1 })
  );
  const auditCreate = vi.fn<(args: AuditCreateArgs) => Promise<{ id: string }>>(
    async () => ({ id: 'audit_1' })
  );
  // Simulates the transactional claim: writes inside a callback that
  // throws are rolled back (erased from the committed record), matching
  // Prisma interactive-transaction semantics closely enough to catch a
  // watchdog that splits the CAS and audit into separate autocommits.
  const committedAudits: AuditCreateArgs[] = [];
  const committedStatusWrites: UpdateManyArgs[] = [];
  // Plain function, not vi.fn(): wrapping a generic in a Mock erases <T>
  // to unknown and fails DsarWatchdogDb's $transaction signature.
  const transaction = async <T,>(
      fn: (tx: {
        dataSubjectRequest: { updateMany: typeof updateMany };
        auditLog: { create: typeof auditCreate };
      }) => Promise<T>
    ): Promise<T> => {
      const stagedAudits: AuditCreateArgs[] = [];
      const stagedStatusWrites: UpdateManyArgs[] = [];
      const tx = {
        dataSubjectRequest: {
          updateMany: vi.fn(async (args: UpdateManyArgs) => {
            stagedStatusWrites.push(args);
            return updateMany(args);
          }) as typeof updateMany,
        },
        auditLog: {
          create: vi.fn(async (args: AuditCreateArgs) => {
            stagedAudits.push(args);
            return auditCreate(args);
          }) as typeof auditCreate,
        },
      };
      const result = await fn(tx);
      committedAudits.push(...stagedAudits);
      committedStatusWrites.push(...stagedStatusWrites);
      return result;
    };
  const db: DsarWatchdogDb = {
    dataSubjectRequest: { findMany },
    $transaction: transaction,
  };
  return {
    db,
    findMany,
    updateMany,
    auditCreate,
    transaction,
    committedAudits,
    committedStatusWrites,
  };
}

describe('flagStaleProcessingDataSubjectRequests', () => {
  beforeEach(() => {
    logMocks.appError.mockReset();
    logMocks.error.mockReset();
    logMocks.warn.mockReset();
  });

  it('flags only PROCESSING rows past the 15-minute threshold as FAILED with an audit', async () => {
    const stale = makeRow({ id: 'dsr_stale' });
    const { db, findMany, updateMany, auditCreate } = makeDb([stale]);

    const result = await flagStaleProcessingDataSubjectRequests(NOW, { db });

    expect(result).toEqual({ scanned: 1, flagged: 1 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'PROCESSING',
          updatedAt: { lt: new Date(NOW.getTime() - DSAR_STALE_PROCESSING_MS) },
        },
      })
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'dsr_stale', status: 'PROCESSING', updatedAt: stale.updatedAt },
        data: expect.objectContaining({
          status: 'FAILED',
          activeErasureKey: null,
          completedAt: NOW,
        }),
      })
    );
    const failedData = updateMany.mock.calls[0][0].data as {
      notes: string;
      status: string;
    };
    expect(failedData.status).toBe('FAILED');
    expect(failedData.notes).toContain('ERR_JOB_004');
    expect(failedData.notes).toMatch(/never marks COMPLETED/i);
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: 'SYSTEM',
        actorId: DSAR_WATCHDOG_CRON_ID,
        action: 'data_subject.watchdog_failed',
        entityType: 'DataSubjectRequest',
        entityId: 'dsr_stale',
        diff: expect.objectContaining({
          status: 'FAILED',
          reason: 'ERR_JOB_004',
        }),
      }),
    });
    expect(logMocks.appError).toHaveBeenCalledTimes(1);
    const logged = logMocks.appError.mock.calls[0][0] as { code: string };
    expect(logged.code).toBe('ERR_JOB_004');
  });

  it('keeps an old request active when its progress clock was recently refreshed', async () => {
    const row = makeRow({ id: 'recent-progress', updatedAt: NOW });
    const { db, findMany, updateMany } = makeDb([row]);
    findMany.mockImplementation(async ({ where }) => {
      const filter = where as { requestedAt?: { lt: Date }; updatedAt?: { lt: Date } };
      const field = filter.updatedAt ? 'updatedAt' : 'requestedAt';
      return row[field] < filter[field]!.lt ? [row] : [];
    });
    expect(await flagStaleProcessingDataSubjectRequests(NOW, { db })).toEqual({ scanned: 0, flagged: 0 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('never writes COMPLETED and never touches COMPLETED or recent PROCESSING rows', async () => {
    const { db, findMany, updateMany, auditCreate } = makeDb([]);

    const result = await flagStaleProcessingDataSubjectRequests(NOW, { db });

    expect(result).toEqual({ scanned: 0, flagged: 0 });
    expect(findMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        where: {
          status: 'PROCESSING',
          updatedAt: { lt: new Date(NOW.getTime() - DSAR_STALE_PROCESSING_MS) },
        },
      })
    );
    expect(updateMany).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
    expect(logMocks.appError).not.toHaveBeenCalled();
    expect(
      updateMany.mock.calls.map((call) => (call[0].data as { status: string }).status)
    ).not.toContain('COMPLETED');
  });

  it('skips the audit when the compare-and-swap no longer matches PROCESSING', async () => {
    const stale = makeRow({ id: 'dsr_raced' });
    const { db, updateMany, auditCreate } = makeDb([stale]);
    updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await flagStaleProcessingDataSubjectRequests(NOW, { db });

    expect(result).toEqual({ scanned: 1, flagged: 0 });
    expect(auditCreate).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect((updateMany.mock.calls[0][0].data as { status: string }).status).toBe(
      'FAILED'
    );
  });

  // Round-2 review finding: the FAILED flip and its audit record were two
  // autocommit writes — an audit failure after the flip stranded a FAILED
  // row whose retry is filtered out by the PROCESSING predicate, so the
  // promised compliance record was never written. Both must commit
  // together or not at all.
  it('an audit-insert failure rolls back the FAILED flip (nothing commits, error propagates for retry)', async () => {
    const stale = makeRow({ id: 'dsr_audit_fails' });
    const { db, auditCreate, committedStatusWrites, committedAudits } =
      makeDb([stale]);
    auditCreate.mockRejectedValueOnce(new Error('transient audit failure'));

    await expect(
      flagStaleProcessingDataSubjectRequests(NOW, { db })
    ).rejects.toThrow('transient audit failure');

    // Nothing committed: the row is still PROCESSING for the next run,
    // which will re-claim it and write BOTH records together.
    expect(committedStatusWrites).toEqual([]);
    expect(committedAudits).toEqual([]);
  });
});


it('keeps subject identifiers out of watchdog logs and writer records', async () => {
  const row = makeRow({ id: 'legacy_request' });
  const state = makeDb([row]);
  await flagStaleProcessingDataSubjectRequests(NOW, { db: state.db });
  const key = subjectLedgerKey(row.subjectEmail);
  expect(state.committedStatusWrites[0].data).toMatchObject({ subjectEmail: key });
  expect(state.committedAudits[0].data).toMatchObject({ diff: { subjectKey: key } });
  expect(JSON.stringify([...state.committedStatusWrites, ...state.committedAudits])).not.toContain(row.subjectEmail);
  const logged = logMocks.appError.mock.calls[0][0];
  expect(logged.context.requestId).toBe(row.id);
  expect(JSON.stringify(logged)).not.toContain(row.subjectEmail);
  expect(JSON.stringify(logged)).not.toContain(key);
});

it.each(['', 'short'])('skips an unkeyable legacy row with a fixed reason and processes the next keyed row (%j)', async key => {
  const keyed = subjectLedgerKey('other@example.com');
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', key);
  const state = makeDb([makeRow({ id: 'legacy' }), makeRow({ id: 'keyed', subjectEmail: keyed })]);
  await expect(flagStaleProcessingDataSubjectRequests(NOW, { db: state.db })).resolves.toEqual({ scanned: 2, flagged: 1 });
  expect(state.committedStatusWrites).toHaveLength(1);
  expect(state.committedStatusWrites[0]).toMatchObject({ where: { id: 'keyed' }, data: { subjectEmail: keyed, status: 'FAILED' } });
  expect(state.committedAudits).toHaveLength(1);
  expect(logMocks.warn).toHaveBeenCalledWith('Skipping stale data-subject request', { requestId: 'legacy', reason: 'ERASURE_KEY_UNAVAILABLE' });
  expect(JSON.stringify(logMocks.warn.mock.calls)).not.toContain('ada@example.com');
});
