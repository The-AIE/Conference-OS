/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { stripeObjectId } from '@/lib/payments/stripe-object-id';
const NAME = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected;
const NOW = new Date('2026-08-29T14:00:00.000Z');
const ORPHAN_CURSOR = 'invoice-refund-orphan-cursor';
type Row = { id: string; [key: string]: unknown };
const mem = vi.hoisted(() => ({
  mode: 'throw' as 'throw' | 'mem', db: 0, create: 0, creates: [] as unknown[][],
  held: false, owner: 0, seq: 0, reg: 0, events: [] as Row[], pending: [] as Row[], audits: [] as Row[],
}));
const guard = () => { mem.db += 1; if (mem.mode !== 'mem') throw new Error('flag-off database access'); };
const byId = (rows: Row[], id: string) => rows.find(row => row.id === id) ?? null;
const sortTake = (rows: Row[], take?: number) => { const sorted = [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1)); return take ? sorted.slice(0, take) : sorted; };
function tx(id: number) {
  return {
    $queryRaw: async () => { guard(); if (mem.held || mem.owner) return [{ locked: false }]; mem.owner = id; return [{ locked: true }]; },
    auditLog: {
      findMany: async () => { guard(); return []; },
      findUnique: async ({ where }: { where: { id: string } }) => { guard(); return byId(mem.audits, where.id); },
      upsert: async ({ where, update, create }: { where: { id: string }; update: { diff?: unknown }; create: Row }) => {
        guard();
        const found = byId(mem.audits, where.id);
        if (found) { if (update.diff) found.diff = update.diff; return found; }
        mem.audits.push({ id: create.id, action: create.action, entityId: create.entityId, diff: create.diff });
        return create;
      },
    },
    domainEvent: {
      findMany: async ({ where, take }: { where: { name?: string; eventId?: string; id?: { gt?: string }; payload?: { path: string[]; equals: unknown } }; take?: number }) => {
        guard();
        return sortTake(mem.events.filter(row => (!where.name || row.name === where.name) && (!where.eventId || row.eventId === where.eventId) && (!where.id?.gt || String(row.id) > where.id.gt) && (!where.payload || (row.payload as Row)[where.payload.path[0]] === where.payload.equals)), take);
      },
      findUnique: async ({ where }: { where: { id: string } }) => { guard(); const row = byId(mem.events, where.id); return row ? { payload: row.payload } : null; },
      update: async ({ where, data }: { where: { id: string }; data: { payload: unknown } }) => { guard(); const row = byId(mem.events, where.id); if (!row) throw new Error('missing event'); row.payload = data.payload; return row; },
      createMany: async ({ data }: { data: Row[] }) => { guard(); let count = 0; for (const row of data) { if (byId(mem.events, String(row.id))) continue; mem.events.push({ id: String(row.id), eventId: row.eventId, name: row.name, createdAt: row.createdAt ?? new Date(), payload: row.payload }); count += 1; } return { count }; },
    },
    // Subjects in this mock are invoice-owned; ownership filtering is covered by the integration suite.
    registration: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => { guard(); return where.id.in.map(id => ({ id })); } },
    groupOrder: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => { guard(); return where.id.in.map(id => ({ id })); } },
    pendingRefund: {
      findMany: async ({ where, take }: { where: { status?: string; id?: { gt?: string }; OR?: Array<{ stripeRefundId?: { in: string[] }; paymentIntentId?: { in: string[] } }> }; take?: number }) => {
        guard();
        return sortTake(mem.pending.filter(row => (!where.status || row.status === where.status) && (!where.id?.gt || String(row.id) > where.id.gt) && (!where.OR || where.OR.some(clause => clause.stripeRefundId?.in?.includes(String(row.stripeRefundId)) || clause.paymentIntentId?.in?.includes(String(row.paymentIntentId))))), take);
      },
      upsert: async () => { guard(); },
    },
  };
}
vi.mock('@/lib/db', () => ({
  get prisma() {
    return new Proxy({
      $transaction: async (fn: (client: ReturnType<typeof tx>) => Promise<unknown>) => {
        guard();
        const id = ++mem.seq;
        try { return await fn(tx(id)); } finally { if (mem.owner === id) mem.owner = 0; }
      },
    }, { get(target, prop) { if (prop in target) return target[prop as keyof typeof target]; mem.reg += 1; throw new Error(`seat write ${String(prop)}`); } });
  },
}));
vi.mock('@/lib/stripe', () => ({
  stripe: { refunds: { create: (...args: unknown[]) => {
    mem.create += 1; mem.creates.push(args);
    if (mem.mode !== 'mem') throw new Error('flag-off provider access');
    return Promise.resolve({ id: 're_retry_1', status: 'failed' });
  } } },
}));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
import { retryDueInvoiceRefunds } from '@/lib/payments/invoice-refund-retries';
function resetMem() {
  mem.mode = 'mem'; mem.db = 0; mem.create = 0; mem.creates = []; mem.held = false; mem.owner = 0; mem.reg = 0;
  mem.events = []; mem.pending = []; mem.audits = [];
  vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
}
function due(id: string, payload: Record<string, unknown>, createdAt = NOW) {
  mem.events.push({ id, eventId: 'evt', name: NAME, createdAt, payload: { subjectKind: 'registration', refundAttempt: 0, retryAt: NOW.getTime() - 1_000, ...payload } });
}
function failed(row: Record<string, unknown> & { id: string }) {
  mem.pending.push({ eventId: 'evt', subjectKind: 'REGISTRATION', status: 'FAILED', createdAt: NOW, ...row });
}
function sentKey() {
  return (mem.creates.at(-1)?.[1] as { idempotencyKey?: string } | undefined)?.idempotencyKey;
}
describe('invoice refund retry flag', () => {
  beforeEach(() => { mem.mode = 'throw'; mem.db = 0; mem.create = 0; vi.unstubAllEnvs(); delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS; });
  it.each([undefined, 'false', '', 'TRUE'])('flag %s does not call the provider or write rows', async (flag) => {
    if (flag === undefined) delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS;
    else vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
    await expect(retryDueInvoiceRefunds()).resolves.toEqual({ attempted: 0 });
    expect(mem.create).toBe(0);
    expect(mem.db).toBe(0);
  });
});
describe('stripeObjectId values used by the refund sweep', () => {
  it.each([
    ['pi', 'pi_due_1', true], ['pi', 'pi_test_1', true], ['re', 're_retry_1', true], ['re', 're_pending_0', true], ['in', 'in_due_1', true],
    ['pi', 're_due_1', false], ['re', 'pi_due_1', false], ['in', 'cs_test_1', false], ['pi', 'pi_', false], ['pi', 'not-a-pi', false], ['re', 'uncreated:registration-1', false],
  ] as const)('prefix %s accepts %s only when it is that object id', (prefix, value, accepted) => {
    expect(stripeObjectId(value, prefix)).toBe(accepted ? value : null);
    expect(stripeObjectId({ id: value }, prefix)).toBe(accepted ? value : null);
  });
});
describe('invoice-owned retry selection', () => {
  beforeEach(resetMem);
  it('selects a cs_ session whose reason is invoice_owned', async () => {
    due('owned', { refundStatus: 'failed', stripePaymentId: 'pi_owned_1', sessionId: 'cs_owned_1', reason: 'invoice_owned', subjectId: 'reg_owned' });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.create).toBe(1);
    expect(mem.creates[0]?.[0]).toEqual({ payment_intent: 'pi_owned_1' });
  });
  it('selects an in_ invoice id with no Checkout session', async () => {
    due('invoice', { refundStatus: 'failed', stripePaymentId: 'pi_invoice_1', invoiceId: 'in_only_1', subjectId: 'reg_invoice' });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.create).toBe(1);
    expect(mem.creates[0]?.[0]).toEqual({ payment_intent: 'pi_invoice_1' });
  });
  it('does not claim a cs_ Checkout rejection with no invoice reason or invoice id', async () => {
    due('checkout', { refundStatus: 'failed', stripePaymentId: 'pi_cs_1', sessionId: 'cs_demo_1', subjectId: 'reg_cs' });
    await expect(retryDueInvoiceRefunds({ now: NOW })).resolves.toMatchObject({ attempted: 0 });
    expect(mem.create).toBe(0);
    expect(mem.events[0]?.payload).toMatchObject({ refundAttempt: 0 });
    expect((mem.events[0]?.payload as Row).refundOutcomePending).toBeUndefined();
    expect(mem.reg).toBe(0);
  });
});
describe('unconfirmed refund key', () => {
  beforeEach(resetMem);
  it('retries an unconfirmed legacy-scope capture with the original key', async () => {
    const subjectId = 'reg_legacy';
    due('legacy', { refundStatus: 'failed', stripePaymentId: 'pi_legacy_1', invoiceId: 'in_legacy_1', subjectId, idempotencyKey: `${NAME}:${subjectId}` });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(sentKey()).toBe(`conference-os-refund-registration-${subjectId}`);
    expect(sentKey()).not.toContain('pi_legacy_1');
  });
  it.each(['inventory_reassigned', 'discount_unavailable'] as const)('retries an unconfirmed %s rejection with the original key', async (reason) => {
    const subjectId = 'reg_reject';
    due('reject', { refundStatus: 'failed', stripePaymentId: 'pi_reject_1', invoiceId: 'in_reject_1', subjectId, reason });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(sentKey()).toBe(`conference-os-refund-registration-${subjectId}`);
    expect(sentKey()).not.toContain(':attempt-');
    expect(sentKey()).not.toContain('pi_reject_1');
  });
  it('sends the stored scope when one is present', async () => {
    due('stored', { refundStatus: 'failed', stripePaymentId: 'pi_stored_1', invoiceId: 'in_stored_1', subjectId: 'reg_stored', refundIdempotencyScope: 'conference-os-refund-stored-scope' });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.creates[0]?.[1]).toEqual({ idempotencyKey: 'conference-os-refund-stored-scope' });
  });
  it('uses an attempt-suffixed key after a confirmed failed refund id', async () => {
    due('confirmed', { refundStatus: 'failed', stripePaymentId: 'pi_confirmed_1', stripeRefundId: 're_confirmed_1', invoiceId: 'in_confirmed_1', subjectId: 'reg_confirmed', refundAttempt: 1 });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(sentKey()).toContain(':attempt-2');
    expect((mem.events[0]?.payload as Row).stripeRefundId).toBe('re_retry_1');
  });
  it('sends one refund when two due activity rows share a subject and payment', async () => {
    due('dup_a', { refundStatus: 'failed', stripePaymentId: 'pi_dup_1', stripeRefundId: 're_dup_a', invoiceId: 'in_dup_1', subjectId: 'reg_dup', refundAttempt: 1 });
    due('dup_b', { refundStatus: 'failed', stripePaymentId: 'pi_dup_1', invoiceId: 'in_dup_1', subjectId: 'reg_dup', idempotencyKey: NAME + ':reg_dup' });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.create).toBe(1);
    expect(mem.creates[0]?.[1]).toEqual({ idempotencyKey: 'conference-os-refund-registration-reg_dup-pi_dup_1:attempt-2' });
    expect(mem.events.find(row => row.id === 'dup_b')?.payload).toMatchObject({ refundRetrySuppressed: true });
  });
  it('does not retry the duplicate row on a later run while the first retry is backing off', async () => {
    due('dup_a', { refundStatus: 'failed', stripePaymentId: 'pi_dup_1', stripeRefundId: 're_dup_a', invoiceId: 'in_dup_1', subjectId: 'reg_dup', refundAttempt: 1 });
    due('dup_b', { refundStatus: 'failed', stripePaymentId: 'pi_dup_1', invoiceId: 'in_dup_1', subjectId: 'reg_dup', idempotencyKey: NAME + ':reg_dup' });
    await retryDueInvoiceRefunds({ now: NOW });
    // Simulate the duplicate losing its marker, as a row written before this fix would.
    const dupB = mem.events.find(row => row.id === 'dup_b');
    if (dupB) dupB.payload = { ...(dupB.payload as Row), refundRetrySuppressed: false, retryAt: NOW.getTime() - 1 };
    await retryDueInvoiceRefunds({ now: new Date(NOW.getTime() + 60_000) });
    expect(mem.create).toBe(1);
  });
  it('still retries distinct payments for the same subject', async () => {
    due('pay_a', { refundStatus: 'failed', stripePaymentId: 'pi_sep_a', invoiceId: 'in_sep', subjectId: 'reg_sep' });
    due('pay_b', { refundStatus: 'failed', stripePaymentId: 'pi_sep_b', invoiceId: 'in_sep', subjectId: 'reg_sep' });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.create).toBe(2);
  });
  it('creates once when two claims overlap', async () => {
    due('overlap', { refundStatus: 'failed', stripePaymentId: 'pi_overlap_1', invoiceId: 'in_overlap_1', subjectId: 'reg_overlap' });
    const [left, right] = await Promise.all([retryDueInvoiceRefunds({ now: NOW }), retryDueInvoiceRefunds({ now: NOW })]);
    expect(mem.create).toBe(1);
    expect(left.attempted + right.attempted).toBe(1);
    expect(mem.reg).toBe(0);
  });
});
describe('orphan failed-ledger page', () => {
  beforeEach(resetMem);
  it('reaches a newer orphan after a page of older rows that are not due orphans', async () => {
    for (let index = 0; index < 100; index += 1) {
      const id = `a${String(index).padStart(3, '0')}`;
      failed({ id, stripeRefundId: `re_old_${index}`, paymentIntentId: `pi_old_${index}`, subjectId: `reg_old_${index}` });
      due(`e${id}`, { refundStatus: 'failed', stripePaymentId: `pi_old_${index}`, stripeRefundId: `re_old_${index}`, subjectId: `reg_old_${index}`, invoiceId: 'in_old', retryAt: NOW.getTime() + 86_400_000 });
    }
    failed({ id: 'a100', stripeRefundId: 're_new_1', paymentIntentId: 'pi_new_1', subjectId: 'reg_new' });
    const first = await retryDueInvoiceRefunds({ now: NOW });
    expect(first.attempted).toBe(0);
    expect(mem.create).toBe(0);
    expect(mem.audits.find(row => row.id === ORPHAN_CURSOR)?.diff).toEqual({ cursor: 'a099' });
    expect(mem.events.some(row => (row.payload as Row).stripePaymentId === 'pi_new_1')).toBe(false);
    const second = await retryDueInvoiceRefunds({ now: NOW });
    expect(second.attempted).toBe(1);
    expect(mem.creates.at(-1)?.[0]).toEqual({ payment_intent: 'pi_new_1' });
  });
  it('does not advance the orphan cursor while the advisory lock is held', async () => {
    mem.audits.push({ id: ORPHAN_CURSOR, action: 'invoice.refund_orphan_cursor', entityId: 'invoice-refund-retries', diff: { cursor: 'a050' } });
    mem.held = true;
    failed({ id: 'a100', stripeRefundId: 're_locked_1', paymentIntentId: 'pi_locked_1', subjectId: 'reg_locked' });
    await expect(retryDueInvoiceRefunds({ now: NOW })).resolves.toMatchObject({ attempted: 0 });
    expect(mem.create).toBe(0);
    expect(mem.audits.find(row => row.id === ORPHAN_CURSOR)?.diff).toEqual({ cursor: 'a050' });
  });
});
describe('orphan retry window', () => {
  beforeEach(resetMem);
  it('sends an orphan older than 7 days to review and does not create', async () => {
    failed({ id: 'old', stripeRefundId: 're_old_orphan', paymentIntentId: 'pi_old_orphan', subjectId: 'reg_old_orphan', createdAt: new Date(NOW.getTime() - 8 * 24 * 3_600_000) });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.create).toBe(0);
    expect(mem.audits.filter(row => row.action === 'invoice.refund_review' && row.entityId === 'reg_old_orphan')).toHaveLength(1);
    expect(mem.reg).toBe(0);
  });
  it('measures a later scan from the original failure time', async () => {
    const createdAt = new Date(NOW.getTime() - 6 * 24 * 3_600_000);
    failed({ id: 'win', stripeRefundId: 're_win_1', paymentIntentId: 'pi_win_1', subjectId: 'reg_win', createdAt });
    await retryDueInvoiceRefunds({ now: NOW });
    expect(mem.create).toBe(1);
    expect(mem.events.find(row => (row.payload as Row).stripePaymentId === 'pi_win_1')?.createdAt).toEqual(createdAt);
    mem.create = 0; mem.creates = [];
    await retryDueInvoiceRefunds({ now: new Date(createdAt.getTime() + 8 * 24 * 3_600_000) });
    expect(mem.create).toBe(0);
    expect(mem.audits.filter(row => row.action === 'invoice.refund_review')).toHaveLength(1);
    expect(mem.reg).toBe(0);
  });
});
