/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));

import {
  recordTerminalRefundUpdated,
  settlePendingRefundFromTerminalDelivery,
  terminalRefundDeliveryId,
} from '@/lib/payments/refund-terminal-delivery';

type PendingRow = {
  id: string;
  stripeRefundId: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  eventId: string;
  subjectKind: 'REGISTRATION' | 'GROUP_ORDER';
  lastError: string | null;
  resolvedAt: Date | null;
};

type AuditRow = { id: string; diff: unknown };
type ActivityRow = { id: string; eventId: string; name: string; payload: Record<string, unknown> };

function memoryDb(hooks: { afterPendingCheck?: () => void; afterPendingInsert?: () => void } = {}) {
  const pending = new Map<string, PendingRow>();
  const audits = new Map<string, AuditRow>();
  const events: ActivityRow[] = [];
  const db = {
    pendingRefund: {
      findUnique: async ({ where }: { where: { stripeRefundId: string } }) => {
        const row = pending.get(where.stripeRefundId) ?? null;
        hooks.afterPendingCheck?.();
        return row;
      },
      updateMany: async ({ where, data }: { where: { stripeRefundId: string; status: string }; data: Partial<PendingRow> }) => {
        const row = pending.get(where.stripeRefundId);
        if (!row || row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    auditLog: {
      findUnique: async ({ where }: { where: { id: string } }) => audits.get(where.id) ?? null,
      create: async ({ data }: { data: AuditRow }) => {
        hooks.afterPendingInsert?.();
        if (audits.has(data.id)) {
          const error = Object.assign(new Error('unique'), { code: 'P2002' });
          throw error;
        }
        audits.set(data.id, { id: data.id, diff: data.diff });
        return data;
      },
    },
    domainEvent: {
      findMany: async ({ where }: { where: { eventId: string; payload: { equals: string } } }) =>
        events.filter(row => row.eventId === where.eventId && row.payload.stripeRefundId === where.payload.equals),
      update: async ({ where, data }: { where: { id: string }; data: { payload: Record<string, unknown> } }) => {
        const row = events.find(item => item.id === where.id);
        if (!row) throw new Error('missing activity');
        row.payload = data.payload;
        return row;
      },
    },
  };
  return { db, pending, audits, events };
}

describe('terminal refund delivery vs concurrent PENDING insert', () => {
  it('settles a PENDING row inserted after the existence check and before the terminal audit write', async () => {
    const refundId = 're_race_1';
    const { db, pending, audits, events } = memoryDb({
      afterPendingCheck: () => {
        if (pending.has(refundId)) return;
        pending.set(refundId, {
          id: 'pr_race_1',
          stripeRefundId: refundId,
          status: 'PENDING',
          eventId: 'evt_race',
          subjectKind: 'REGISTRATION',
          lastError: null,
          resolvedAt: null,
        });
        events.push({
          id: 'act_race_1',
          eventId: 'evt_race',
          name: 'registration.captured_payment_rejected',
          payload: { stripeRefundId: refundId, refundStatus: 'pending', refundAttempt: 1 },
        });
      },
    });

    await expect(recordTerminalRefundUpdated({ id: refundId, status: 'succeeded' }, db as never)).resolves.toEqual({ stored: true });
    expect(audits.get(terminalRefundDeliveryId(refundId))?.diff).toEqual({ refundId, status: 'succeeded' });
    expect(pending.get(refundId)).toMatchObject({ status: 'SUCCEEDED', lastError: null });
    expect(events[0]?.payload).toMatchObject({ refundStatus: 'succeeded' });
  });

  it('settles a PENDING insert that lands after a terminal delivery was already stored', async () => {
    const refundId = 're_race_2';
    const { db, pending, audits } = memoryDb();
    audits.set(terminalRefundDeliveryId(refundId), { id: terminalRefundDeliveryId(refundId), diff: { refundId, status: 'failed' } });
    pending.set(refundId, {
      id: 'pr_race_2',
      stripeRefundId: refundId,
      status: 'PENDING',
      eventId: 'evt_race',
      subjectKind: 'REGISTRATION',
      lastError: null,
      resolvedAt: null,
    });

    await expect(settlePendingRefundFromTerminalDelivery(refundId, db as never)).resolves.toBe(true);
    expect(pending.get(refundId)).toMatchObject({ status: 'FAILED', lastError: 'refund_failed' });
  });

  it('does not rewrite a ledger row that was already present before the terminal delivery', async () => {
    const refundId = 're_present_1';
    const { db, pending, audits } = memoryDb();
    pending.set(refundId, {
      id: 'pr_present_1',
      stripeRefundId: refundId,
      status: 'PENDING',
      eventId: 'evt_race',
      subjectKind: 'REGISTRATION',
      lastError: null,
      resolvedAt: null,
    });

    await expect(recordTerminalRefundUpdated({ id: refundId, status: 'succeeded' }, db as never)).resolves.toEqual({ stored: false });
    expect(audits.size).toBe(0);
    expect(pending.get(refundId)?.status).toBe('PENDING');
  });
});
