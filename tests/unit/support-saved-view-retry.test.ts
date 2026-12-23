/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  rootCount: vi.fn(),
  rootCreate: vi.fn(),
  audit: vi.fn(),
  rootAudit: vi.fn(),
  permission: vi.fn(),
  resolve: vi.fn(),
  log: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: {
  $transaction: mocks.transaction,
  event: { findUnique: mocks.resolve },
  supportSavedView: { count: mocks.rootCount, create: mocks.rootCreate },
  auditLog: { create: mocks.rootAudit },
} }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: mocks.permission }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: mocks.log }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../src/app/(admin)/organizer/events/[slug]/support/actions/_shared', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/app/(admin)/organizer/events/[slug]/support/actions/_shared')>();
  return { ...actual, refreshSupport: vi.fn(actual.refreshSupport) };
});
import { revalidatePath } from 'next/cache';
import { refreshSupport } from '../../src/app/(admin)/organizer/events/[slug]/support/actions/_shared';
import { saveSupportViewAction } from '../../src/app/(admin)/organizer/events/[slug]/support/actions/views';
import { SERIALIZABLE_CONFLICT } from '@/lib/prisma-retry';

const tx = { supportSavedView: { count: mocks.count, create: mocks.create }, auditLog: { create: mocks.audit } };
const input = { name: 'My view', filtersJson: {}, sortJson: {} };
const conflict = () => new Prisma.PrismaClientKnownRequestError('private database diagnostic', {
  code: 'P2034', clientVersion: 'test',
});
const driverConflict = () => Object.assign(new Error('private database diagnostic'), {
  name: 'DriverAdapterError', cause: { kind: 'TransactionWriteConflict' },
});
let committed: number;

describe('saved-view production action/retry seam (#474)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    committed = 0;
    mocks.permission.mockResolvedValue('owner');
    mocks.resolve.mockResolvedValue({ id: 'event', slug: 'demo' });
    mocks.count.mockResolvedValue(24);
    mocks.create.mockResolvedValue({ id: 'view' });
    mocks.audit.mockResolvedValue({ id: 'audit' });
    mocks.transaction.mockImplementation(async callback => {
      const result = await callback(tx);
      committed++;
      return result;
    });
    vi.mocked(revalidatePath).mockImplementation(() => {
      expect(committed).toBe(1);
    });
  });

  function expectLocalTransaction(attempts: number) {
    expect(mocks.transaction).toHaveBeenCalledTimes(attempts);
    for (const call of mocks.transaction.mock.calls) {
      expect(call[1]).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }
    expect(mocks.rootCount).not.toHaveBeenCalled();
    expect(mocks.rootCreate).not.toHaveBeenCalled();
    expect(mocks.rootAudit).not.toHaveBeenCalled();
    expect(mocks.permission).toHaveBeenCalledTimes(1);
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
  }

  it('474-AC3: one P2034 at commit retries once and refreshes exactly once after commit', async () => {
    mocks.transaction.mockImplementationOnce(async callback => {
      await callback(tx);
      expect(refreshSupport).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
      throw conflict();
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: true, id: 'view', message: 'Saved view “My view”',
    });
    expectLocalTransaction(2);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    for (const call of mocks.count.mock.calls) {
      expect(call).toEqual([{ where: { eventId: 'event', ownerClerkId: 'owner' } }]);
    }
    expect(committed).toBe(1);
    expect(refreshSupport).toHaveBeenCalledExactlyOnceWith('demo');
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([
      ['/organizer/events/demo/support'],
      ['/organizer/events/demo/support/settings'],
      ['/organizer/support/sponsors'],
    ]);
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it('three P2034 failures return the fixed retryable failure with no refresh or raw diagnostic', async () => {
    mocks.transaction.mockImplementation(async callback => {
      await callback(tx);
      throw conflict();
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: false, code: SERIALIZABLE_CONFLICT.code,
      error: 'Saved view could not be created because another change was in progress. Try again.',
    });
    expectLocalTransaction(3);
    expect(committed).toBe(0);
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it('commits only the successful attempt\'s view and required audit without storing filter text', async () => {
    const storedViews: unknown[] = [];
    const storedAudits: unknown[] = [];
    let attempts = 0;
    mocks.transaction.mockImplementation(async callback => {
      const views: unknown[] = [];
      const audits: unknown[] = [];
      mocks.create.mockImplementation(async data => { views.push(data); return { id: 'view' }; });
      mocks.audit.mockImplementation(async data => { audits.push(data); return { id: 'audit' }; });
      const result = await callback(tx);
      expect(audits).toEqual([{ data: {
        actorType: 'HUMAN', actorId: 'owner', action: 'support.saved_view.create',
        entityType: 'SupportSavedView', entityId: 'view', diff: { eventId: 'event', shared: true },
      } }]);
      expect(refreshSupport).not.toHaveBeenCalled();
      if (++attempts === 1) throw conflict();
      storedViews.push(...views);
      storedAudits.push(...audits);
      committed++;
      return result;
    });
    expect(await saveSupportViewAction('demo', { ...input, shared: true })).toEqual({
      success: true, id: 'view', message: 'Saved view “My view”',
    });
    expectLocalTransaction(2);
    expect(storedViews).toHaveLength(1);
    expect(storedAudits).toHaveLength(1);
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(refreshSupport).toHaveBeenCalledExactlyOnceWith('demo');
    expect(revalidatePath).toHaveBeenCalledTimes(3);
  });

  it('rolls back the view when the required audit fails, without retry or post-commit effects', async () => {
    const storedViews: unknown[] = [];
    const storedAudits: unknown[] = [];
    mocks.transaction.mockImplementation(async callback => {
      const views: unknown[] = [];
      const audits: unknown[] = [];
      mocks.create.mockImplementation(async data => { views.push(data); return { id: 'view' }; });
      mocks.audit.mockImplementation(async data => {
        audits.push(data);
        throw new Error('private audit database diagnostic');
      });
      const result = await callback(tx);
      storedViews.push(...views);
      storedAudits.push(...audits);
      committed++;
      return result;
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({ success: false, error: 'Failed to save view' });
    expectLocalTransaction(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(storedViews).toEqual([]);
    expect(storedAudits).toEqual([]);
    expect(committed).toBe(0);
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(mocks.log.mock.calls).toEqual([['saveSupportViewAction failed:']]);
  });

  it('full quota creates neither a view nor an audit and runs no post-commit effects', async () => {
    mocks.count.mockResolvedValue(25);
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: false, error: 'Limit of 25 saved views per event reached',
    });
    expectLocalTransaction(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('a non-P2034 failure is not retried and keeps the generic failure without logging database details', async () => {
    mocks.transaction.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private database diagnostic', {
      code: 'P2002', clientVersion: 'test',
    }));
    expect(await saveSupportViewAction('demo', input)).toEqual({ success: false, error: 'Failed to save view' });
    expect(mocks.log.mock.calls).toEqual([['saveSupportViewAction failed:']]);
    expectLocalTransaction(1);
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('a P2034 from event resolution is not mislabeled as an exhausted transaction', async () => {
    mocks.resolve.mockRejectedValue(conflict());
    expect(await saveSupportViewAction('demo', input)).toEqual({ success: false, error: 'Failed to save view' });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(refreshSupport).not.toHaveBeenCalled();
  });

  it('a P2034 from post-commit refresh does not retry the committed create or claim exhaustion', async () => {
    vi.mocked(revalidatePath).mockImplementation(() => { throw conflict(); });
    expect(await saveSupportViewAction('demo', input)).toEqual({ success: false, error: 'Failed to save view' });
    expectLocalTransaction(1);
    expect(committed).toBe(1);
    expect(refreshSupport).toHaveBeenCalledExactlyOnceWith('demo');
  });

  it('retries a driver serialization conflict at commit and refreshes only the successful commit', async () => {
    mocks.transaction.mockImplementationOnce(async callback => {
      await callback(tx);
      expect(refreshSupport).not.toHaveBeenCalled();
      throw driverConflict();
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: true, id: 'view', message: 'Saved view “My view”',
    });
    expectLocalTransaction(2);
    expect(committed).toBe(1);
    expect(refreshSupport).toHaveBeenCalledExactlyOnceWith('demo');
    expect(revalidatePath).toHaveBeenCalledTimes(3);
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it('three driver serialization conflicts return the same fixed retryable failure without effects', async () => {
    mocks.transaction.mockImplementation(async callback => {
      await callback(tx);
      throw driverConflict();
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: false, code: SERIALIZABLE_CONFLICT.code,
      error: 'Saved view could not be created because another change was in progress. Try again.',
    });
    expectLocalTransaction(3);
    expect(committed).toBe(0);
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it.each([
    ['direct SQLSTATE 40001', () => Object.assign(new Error('private database diagnostic'), { code: '40001' })],
    ['driver cause SQLSTATE 40001', () => Object.assign(new Error('private database diagnostic'), {
      name: 'DriverAdapterError', cause: { code: '40001' },
    })],
    ['driver TransactionWriteConflict message', () => Object.assign(new Error('TransactionWriteConflict'), {
      name: 'DriverAdapterError',
    })],
  ])('%s retries at commit and refreshes only the successful commit', async (_, makeConflict) => {
    mocks.transaction.mockImplementationOnce(async callback => {
      await callback(tx);
      expect(refreshSupport).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
      throw makeConflict();
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: true, id: 'view', message: 'Saved view “My view”',
    });
    expectLocalTransaction(2);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(committed).toBe(1);
    expect(refreshSupport).toHaveBeenCalledExactlyOnceWith('demo');
    expect(revalidatePath).toHaveBeenCalledTimes(3);
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it.each([
    ['direct SQLSTATE 40001', () => Object.assign(new Error('private database diagnostic'), { code: '40001' })],
    ['driver cause SQLSTATE 40001', () => Object.assign(new Error('private database diagnostic'), {
      name: 'DriverAdapterError', cause: { code: '40001' },
    })],
    ['driver TransactionWriteConflict message', () => Object.assign(new Error('TransactionWriteConflict'), {
      name: 'DriverAdapterError',
    })],
  ])('%s exhaustion returns the exact safe conflict message', async (_, makeConflict) => {
    mocks.transaction.mockImplementation(async callback => {
      await callback(tx);
      throw makeConflict();
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({
      success: false, code: SERIALIZABLE_CONFLICT.code,
      error: 'Saved view could not be created because another change was in progress. Try again.',
    });
    expectLocalTransaction(3);
    expect(mocks.count).toHaveBeenCalledTimes(3);
    expect(mocks.create).toHaveBeenCalledTimes(3);
    expect(committed).toBe(0);
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it.each([
    ['unrelated driver adapter error', Object.assign(new Error('private database diagnostic'), { name: 'DriverAdapterError' })],
    ['unrelated driver adapter cause', Object.assign(new Error('private database diagnostic'), {
      name: 'DriverAdapterError', cause: { kind: 'UniqueConstraintViolation' },
    })],
    ['unrelated SQLSTATE', Object.assign(new Error('private database diagnostic'), { code: '23505' })],
    ['unrelated driver SQLSTATE cause', Object.assign(new Error('private database diagnostic'), {
      name: 'DriverAdapterError', cause: { code: '23505' },
    })],
    ['generic error', new Error('private database diagnostic')],
  ])('%s runs once and preserves the safe generic failure', async (_, error) => {
    mocks.transaction.mockImplementation(async callback => {
      await callback(tx);
      throw error;
    });
    expect(await saveSupportViewAction('demo', input)).toEqual({ success: false, error: 'Failed to save view' });
    expectLocalTransaction(1);
    expect(mocks.count).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(committed).toBe(0);
    expect(mocks.log.mock.calls).toEqual([['saveSupportViewAction failed:']]);
    expect(refreshSupport).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
