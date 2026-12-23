/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
const m = vi.hoisted(() => ({ transaction: vi.fn(), root: vi.fn(), read: vi.fn(), invoice: vi.fn(), intent: vi.fn(), log: vi.fn(), cache: vi.fn(), active: false }));
vi.mock('@/lib/db', () => ({ prisma: { $transaction: m.transaction, ticketInvoice: { findFirst: m.root } } }));
vi.mock('@/lib/stripe', () => ({ stripe: { invoices: { retrieve: m.invoice }, paymentIntents: { retrieve: m.intent } } }));
vi.mock('@/lib/logger', async original => ({ ...await original<typeof import('@/lib/logger')>(), createLogger: () => ({ warn: m.log }) }));
vi.mock('@/lib/ticketing/invoice-due-holds', () => ({ invoiceDueDateHoldsEnabled: () => false }));
vi.mock('@/lib/public-ticket-remaining-cache', () => ({ invalidatePublicTicketRemainingCounts: m.cache }));
import { handleTicketInvoiceEvent } from '@/lib/payments/ticket-invoice';
const conflict = () => new Prisma.PrismaClientKnownRequestError('synthetic', { code: 'P2034', clientVersion: 'test' });
const local = { id: 'local', ticketOrderId: 'order', amountCents: 100, currency: 'usd', ticketOrder: { eventId: 'event', stripeInvoiceId: 'in_fixture', registrations: [] } };
const invoice = { id: 'in_fixture', status: 'paid', currency: 'usd', amount_paid: 100, amount_due: 100, payments: { has_more: false, data: [{ status: 'paid', amount_paid: 100, currency: 'usd', payment: { type: 'payment_intent', payment_intent: 'pi_fixture' } }] } };
const deliver = () => handleTicketInvoiceEvent({ type: 'invoice.paid', data: { object: { id: invoice.id } } });
beforeEach(() => {
  vi.resetAllMocks(); m.active = false;
  m.root.mockImplementation(async () => { expect(m.active).toBe(false); return local; });
  m.invoice.mockImplementation(async () => { expect(m.active).toBe(false); return invoice; });
  m.intent.mockImplementation(async () => { expect(m.active).toBe(false); return { id: 'pi_fixture', status: 'succeeded', amount: 100, amount_received: 100, currency: 'usd' }; });
  m.transaction.mockImplementation(async run => { m.active = true; try { return await run({ ticketInvoice: { findUnique: m.read } }); } finally { m.active = false; } });
});
it.each(['local_evidence_changed', 'payment_identity'] as const)('observes %s once after retry completion with provider work outside attempts', async reason => {
  m.read.mockResolvedValue(reason === 'local_evidence_changed' ? null : { ...local, ticketOrder: { ...local.ticketOrder, registrations: [{ stripePaymentId: 'other' }] } });
  const phases: boolean[] = [];
  m.log.mockImplementation(() => phases.push(m.active));
  let attempts = 0;
  m.transaction.mockImplementation(async run => {
    m.active = true;
    try { const result = await run({ ticketInvoice: { findUnique: m.read } }); if (++attempts < 3) throw conflict(); return result; }
    finally { m.active = false; }
  });
  await deliver();
  expect(m.read).toHaveBeenCalledTimes(3);
  expect(m.log.mock.calls).toEqual([['Ticket invoice evidence rejected', { reason }]]);
  expect(phases).toEqual([false]);
  expect(m.invoice).toHaveBeenCalledTimes(1); expect(m.intent).toHaveBeenCalledTimes(1);
  expect(m.cache).toHaveBeenCalledTimes(1);
});
it('exhaustion discards rejected attempt observations and never invalidates', async () => {
  m.read.mockResolvedValue(null);
  m.transaction.mockImplementation(async run => {
    m.active = true;
    try { await run({ ticketInvoice: { findUnique: m.read } }); throw conflict(); } finally { m.active = false; }
  });
  await expect(deliver()).rejects.toMatchObject({ code: 'P2034' });
  expect(m.read).toHaveBeenCalledTimes(4);
  expect(m.log).not.toHaveBeenCalled(); expect(m.cache).not.toHaveBeenCalled();
  expect(m.invoice).toHaveBeenCalledTimes(1); expect(m.intent).toHaveBeenCalledTimes(1);
});
it('a rejected attempt cannot leak its observation into a different final disposition', async () => {
  m.read.mockResolvedValueOnce(null).mockResolvedValue({ ...local, ticketOrder: { ...local.ticketOrder, registrations: [{ stripePaymentId: 'other' }] } });
  let attempts = 0;
  m.transaction.mockImplementation(async run => {
    const result = await run({ ticketInvoice: { findUnique: m.read } });
    if (++attempts === 1) throw conflict(); return result;
  });
  await deliver();
  expect(m.log.mock.calls).toEqual([['Ticket invoice evidence rejected', { reason: 'payment_identity' }]]);
});
