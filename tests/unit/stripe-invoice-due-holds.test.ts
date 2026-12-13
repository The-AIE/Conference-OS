/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
const seam = vi.hoisted(() => ({ db: {} as Record<string, unknown>, stripe: {} as Record<string, unknown> }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/stripe', () => ({ get stripe() { return seam.stripe; }, getStripe: () => seam.stripe }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn(), requireSiteAdmin: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
import { sendInvoiceWithStripe } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';
import * as inventory from '@/app/(public)/events/[eventSlug]/register/inventory';
import { markInvoicePaidInTransaction, handleTicketInvoiceEvent } from '@/lib/payments/ticket-invoice';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
const now = new Date('2026-12-06T12:00:00Z'), due = new Date('2026-12-13T12:00:00Z');
function fixture() {
  const order = { id: 'order', eventId: 'event', paymentStatus: 'PENDING', paymentMethod: 'INVOICE', stripeInvoiceId: null as string | null,
    billingEmail: 'test@example.com', billingCompany: 'Fixture', billingAddress: 'Fixture', dueAt: now,
    event: { name: 'Fixture', slug: 'fixture', totalCapacity: 2 },
    registrations: [0, 1].map(id => ({ id: String(id), ticketTypeId: 'ticket', status: 'PENDING', createdAt: now,
      inventoryExpiresAt: new Date(now.getTime() + 3600_000) as Date | null, stripePaymentId: null as string | null, paidAmountCents: null as number | null, ticketType: { quantity: 2 } })),
  };
  const local = { id: 'invoice', ticketOrderId: order.id, amountCents: 2000, currency: 'usd', number: 'fixture', status: 'OUTSTANDING', dueAt: now, ticketOrder: order };
  const provider = { id: 'in_fixture', status: 'draft', collection_method: 'send_invoice', due_date: due.getTime() / 1000 as unknown,
    amount_paid: 2000, payments: { has_more: false, data: [{ status: 'paid', amount_paid: 2000, currency: 'usd', payment: { type: 'payment_intent', payment_intent: 'pi_fixture' } }] }, amount_due: 2000, currency: 'usd', lines: { data: [{ amount: 2000 }] }, metadata: { ticketInvoiceId: local.id, ticketOrderId: order.id, eventId: order.eventId } };
  const snapshot = () => structuredClone(local);
  const audits = new Map<string, Record<string, unknown>>(), activities = new Map<string, Record<string, unknown>>();
  const db = {
    ticketInvoice: { findUnique: vi.fn(async () => structuredClone(local)), findFirst: vi.fn(async () => structuredClone(local)), update: vi.fn(async ({ data }: { data: object }) => Object.assign(local, data)) },
    ticketOrder: { findUniqueOrThrow: vi.fn(async () => structuredClone(order)), updateMany: vi.fn(async ({ data }: { data: object }) => { Object.assign(order, data); return { count: 1 }; }), update: vi.fn(async ({ data }: { data: object }) => Object.assign(order, data)) },
    registration: { count: vi.fn(async () => 0),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(order.registrations.find(row => row.id === where.id)!, data)),
      updateMany: vi.fn(async ({ where, data }: { where: { status?: string; groupSeat?: object }; data: object }) => {
        const rows = order.registrations.filter(row => !where.groupSeat && (!where.status || row.status === where.status));
        rows.forEach(row => Object.assign(row, data)); return { count: rows.length };
      }) },
    groupOrder: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => [...audits.values()].find(row => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => audits.get(where.id)!),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => audits.get(where.id) ?? null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(audits.get(where.id)!, data)),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { audits.set(String(data.id ?? audits.size), structuredClone(data)); return data; }),
      upsert: vi.fn(async ({ where, create, update }: { where: { id: string }; create: Record<string, unknown>; update: object }) => {
        const row = audits.get(where.id); if (row) Object.assign(row, update); else audits.set(where.id, structuredClone(create)); return audits.get(where.id);
      }),
    },
    domainEvent: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => activities.get(where.id) ?? null),
      createMany: vi.fn(async ({ data }: { data: { id: string } & Record<string, unknown> }) => { activities.set(data.id, structuredClone(data)); return { count: 1 }; }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(activities.get(where.id)!, structuredClone(data))),
    },
    pendingRefund: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null), deleteMany: vi.fn(async () => ({ count: 0 })), updateMany: vi.fn(async () => ({ count: 0 })) },
    $transaction: async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      const before = snapshot();
      try { return await work(db as unknown as Prisma.TransactionClient); }
      catch (error) { Object.assign(local, before); Object.assign(order, before.ticketOrder); local.ticketOrder = order; throw error; }
    },
  };
  const boundSnapshot = (expiry: Date) => ({ ...snapshot(), ticketOrder: { ...snapshot().ticketOrder, stripeInvoiceId: provider.id, paymentMethod: 'STRIPE', registrations: snapshot().ticketOrder.registrations.map(row => ({ ...row, inventoryExpiresAt: expiry })) } });
  const api = { retrieve: vi.fn(async () => structuredClone(provider)), create: vi.fn(async () => provider),
    finalizeInvoice: vi.fn(async () => { provider.status = 'open'; return structuredClone(provider); }),
    sendInvoice: vi.fn(async () => structuredClone(provider)) };
  const refund = vi.fn(async () => ({ id: 're_fixture', status: 'succeeded', payment_intent: 'pi_fixture' }));
  seam.db = db; seam.stripe = { customers: { create: vi.fn(async () => ({ id: 'cus_fixture' })) }, invoices: api, refunds: { create: refund }, paymentIntents: { retrieve: vi.fn(async () => ({ id: 'pi_fixture', status: 'succeeded', currency: 'usd', amount: 2000, amount_received: 2000 })) } };
  return { order, local, provider, db, api, snapshot, boundSnapshot, audits, activities, refund, send: () => sendInvoiceWithStripe(local.id, order.eventId) };
}
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
it.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'malformed'])('flag %s keeps the current sentinel without provider due evidence', async flag => {
  const f = fixture(); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag); f.provider.due_date = null;
  expect(await f.send()).toHaveProperty('data');
  expect(f.order.registrations.map(row => row.inventoryExpiresAt)).toEqual([STRIPE_INVOICE_OPEN_HOLD_UNTIL, STRIPE_INVOICE_OPEN_HOLD_UNTIL]);
});
it('enabled issuance stores the provider due instant on all seats and both billing records', async () => {
  const f = fixture(); expect(await f.send()).toHaveProperty('data');
  expect(f.order.registrations.map(row => row.inventoryExpiresAt)).toEqual([due, due]);
  expect(f.local.dueAt).toEqual(due); expect(f.order.dueAt).toEqual(due);
});
it.each([undefined, null, '', '1797163200', NaN, Infinity, -1, 0, Number.MAX_SAFE_INTEGER, 1.5, now.getTime() / 1000])('invalid due evidence %s leaves a durable conservative binding', async value => {
  const f = fixture(); f.provider.due_date = value; const bound = f.boundSnapshot(STRIPE_INVOICE_OPEN_HOLD_UNTIL);
  expect(await f.send()).toHaveProperty('error'); expect(f.snapshot()).toEqual(bound);
  expect(f.api.sendInvoice).not.toHaveBeenCalled();
});
it.each(['retrieve', 'finalizeInvoice', 'sendInvoice'] as const)('uncertain %s preserves the last durable issuance phase', async method => {
  const f = fixture(), before = method === 'retrieve' ? f.snapshot() : f.boundSnapshot(method === 'sendInvoice' ? due : STRIPE_INVOICE_OPEN_HOLD_UNTIL);
  if (method === 'sendInvoice') { before.dueAt = due; before.ticketOrder.dueAt = due; }
  f.api[method].mockRejectedValueOnce(new Error('Synthetic transport uncertainty'));
  expect(await f.send()).toHaveProperty('error'); expect(f.snapshot()).toEqual(before);
});
it('a due instant crossed during draft binding retains identity without sending', async () => {
  const f = fixture(), before = f.boundSnapshot(STRIPE_INVOICE_OPEN_HOLD_UNTIL);
  f.db.registration.updateMany.mockImplementationOnce(async ({ data }) => { f.order.registrations.forEach(row => Object.assign(row, data)); vi.setSystemTime(due); return { count: 2 }; });
  expect(await f.send()).toHaveProperty('error'); expect(f.snapshot()).toEqual(before);
});
it('resending after due cannot recreate or extend an expired invoice hold', async () => {
  const f = fixture(); expect(await f.send()).toHaveProperty('data'); const issued = f.snapshot();
  vi.setSystemTime(due); f.provider.due_date = due.getTime() / 1000 + 86400;
  expect(await f.send()).toHaveProperty('error'); expect(f.snapshot()).toEqual(issued);
});
it.each(['before', 'after available', 'after full'] as const)('mocked invoice payment %s preserves the real settlement and refund-once path', async mode => {
  const f = fixture(); expect(await f.send()).toHaveProperty('data');
  vi.setSystemTime(new Date(due.getTime() + (mode === 'before' ? -1 : 0)));
  if (mode === 'after full') f.db.registration.count.mockResolvedValue(1);
  f.provider.status = 'paid';
  const deliver = (type: 'invoice.paid' | 'invoice.voided' | 'invoice.marked_uncollectible') => handleTicketInvoiceEvent({ type, data: { object: f.provider } });
  await deliver('invoice.paid');
  expect(f.local.status).toBe(mode === 'after full' ? 'VOID' : 'PAID');
  expect(f.order.registrations.map(row => row.status)).toEqual(Array(2).fill(mode === 'after full' ? 'CANCELLED' : 'CONFIRMED'));
  expect(f.order.registrations.map(row => row.inventoryExpiresAt)).toEqual([null, null]);
  expect([...f.audits.values()].filter(row => row.action === 'invoice.paid')).toHaveLength(mode === 'after full' ? 0 : 1);
  const settled = f.snapshot(), audits = structuredClone(f.audits), activities = structuredClone(f.activities);
  for (const type of ['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible'] as const) await deliver(type);
  expect(f.snapshot()).toEqual(settled); expect(f.audits).toEqual(audits); expect(f.activities).toEqual(activities);
  expect(f.refund).toHaveBeenCalledTimes(mode === 'after full' ? 1 : 0);
  if (mode === 'after full') expect(f.refund).toHaveBeenCalledWith({ payment_intent: 'pi_fixture' }, { idempotencyKey: 'conference-os-refund-ticket-invoice-in_fixture' });
});
it('organizer recovery instructions distinguish a send attempt from delivery and refund from manual action', () => {
  const guide = readFileSync('docs/user/organizer.md', 'utf8');
  expect(guide).toContain('Local invoice or order amount drift after capture also requires manual review, never an automatic refund. The reconciliation key preserves the exact provider invoice and PaymentIntent identities. Unpaid recovery refuses at or after the finite due instant. Capacity checks may first refuse unavailable seats; expiry checks return "The invoice seat hold has expired. Create a new order before sending a Stripe invoice." Paid-before-webhook recovery returns the existing invoice, including after an interrupted finalization or an elapsed due date, only when identity, amount, currency, and capacity checks pass; it does not settle seats or extend their hold.');
  expect(guide).toContain('A missing invoice or order, changed event ownership, or currency drift during settlement records manual reconciliation instead of automatically refunding an ambiguous capture. These outcomes appear as `invoice.payment_reconciliation` audit rows. Compatible historical paid invoices with missing or legacy seat payment references remain paid on replay. Recovery before the payment webhook returns the existing paid invoice link without another email; expired-hold recovery remains refused.');
  expect(guide).toContain('Enabled finite holds stop counting at the exact due instant, even without a cleanup sweep. Those seats remain pending so an eventual payment rechecks seat capacity and reacquires expired discount uses for the whole order in the existing serializable transaction. Still-active holds keep their reserved discount uses. Payment confirms only if capacity is available and the reacquired discount uses remain valid; otherwise the existing cancellation and refund reconciliation path applies. Replayed or out-of-order invoice events do not recreate the hold or duplicate successful settlement/refund. Legacy invoices stored with payment method `INVOICE`, null expiries, and existing sentinel holds retain their original protection. Card and non-Stripe group holds are unchanged. Turning the flag off restores the default indefinite inventory treatment for outstanding Stripe invoices, so the owner must consider already-issued finite holds before changing it.');
  expect(guide).toContain('Enabled issuance records a delivery attempt before calling Stripe and confirms delivery only after a validated response. Failed or interrupted sends retry with the same provider key for less than 23 hours. Confirmed delivery is never sent again. An unconfirmed attempt outside that window returns an error and requires checking delivery in Stripe.');
  expect(guide).toContain('This also applies when an order was marked PAID locally or is now bound to a different invoice: the additional captured payment is automatically submitted for refund, without changing the existing payment or seats. Check the recorded refund outcome before taking manual action. Each captured PaymentIntent has its own refund outcome, even on the same invoice. A succeeded outcome needs no second refund for that capture; pending or uncertain outcomes require reconciling the original refund in Stripe, not issuing another refund blindly.');
  expect(guide).toContain("Incomplete Stripe invoice payment lists remain retryable. Captured invoice amount or currency mismatches record durable manual review with exact provider and local values before acknowledgement; seats stay unchanged and no automatic refund is issued. Empty or deterministically invalid capture evidence records durable manual reconciliation before acknowledgement. Valid partial captures that sum to the invoice total settle together with one journal per capture; seat refunds require manual handling when a seat can span PaymentIntents. When one capture exactly covers the invoice, that capture owns the paid seats and only surplus captures are refunded; ordering and replay cannot change that ownership. Additional full captures retain separate refund outcomes. Historical refund retries keep the original invoice-scoped key unless Stripe proves a parameter mismatch; in-flight conflicts never switch keys.");
});
it('round 6 settlement evaluates each reservation once for discount and capacity decisions', async () => {
  const f = fixture(), policy = vi.spyOn(inventory, 'hasActiveInventoryReservation');
  f.order.registrations.forEach(row => Object.assign(row, { discountCodeId: 'discount' }));
  try {
    expect(await markInvoicePaidInTransaction(f.db as unknown as Prisma.TransactionClient, f.local.id, f.order.eventId, 'pi_fixture')).toMatchObject({ alreadyPaid: false });
    expect(policy).toHaveBeenCalledTimes(f.order.registrations.length);
    expect(f.db.registration.count).toHaveBeenCalledTimes(4); expect(f.order.registrations.every(row => row.status === 'CONFIRMED')).toBe(true);
  } finally { policy.mockRestore(); }
});
