/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ updateMany: vi.fn(), invalidate: vi.fn(), eventFindMany: vi.fn().mockResolvedValue([{ id: "event-524" }]) }));
vi.mock("@/lib/db", () => ({ prisma: { event: { findMany: mocks.eventFindMany }, registration: { updateMany: mocks.updateMany }, $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ registration: { updateMany: mocks.updateMany } }) } }));
vi.mock("next/cache", () => ({ revalidateTag: mocks.invalidate }));
import { expiredTicketHolds } from "@/inngest/expired-ticket-holds";
import { UNPAID_ORDER_HOLD_MINUTES, UNPAID_ORDER_HOLD_NOTICE, CANCELLED_GROUP_PAYMENT_NOTICE, inventoryHoldCutoffs } from "@/lib/ticketing/inventory-policy";
// Exercise the registered handler with real cleanup and cache invalidation.
type Sweep = { fn: (context: { step: { run: (id: string, work: () => Promise<unknown>) => Promise<unknown> } }) => Promise<unknown> };
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it("schedules bounded pending cleanup every five minutes and invalidates only released seats", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  expect(expiredTicketHolds.opts).toMatchObject({
    id: "expired-ticket-holds", triggers: [{ cron: "*/5 * * * *" }], concurrency: { limit: 1 }, retries: 3,
  });
  const step = { run: async (_id: string, work: () => Promise<unknown>) => work() };
  mocks.updateMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 0 });
  expect(await (expiredTicketHolds as unknown as Sweep).fn({ step })).toEqual({ released: 2 });
  expect(await (expiredTicketHolds as unknown as Sweep).fn({ step })).toEqual({ released: 0 });
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: { eventId: "event-524", NOT: { ticketOrderId: null, groupSeat: null }, status: "PENDING", AND: [{ NOT: { ticketOrder: { stripeInvoiceId: { not: null }, invoice: { status: 'OUTSTANDING' } } } }, { OR: [{ inventoryExpiresAt: null }, { NOT: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } }] }], OR: [
      { inventoryExpiresAt: { lte: now } },
      { createdAt: { lte: new Date("2026-12-01T11:00:00Z") } },
      { inventoryExpiresAt: null, createdAt: { lte: new Date("2026-12-01T11:15:00Z") } },
    ] },
    data: { status: "CANCELLED" },
  });
  expect(mocks.invalidate).toHaveBeenCalledTimes(1);
});
it("pins the full purchaser and organizer hold notice to the policy", () => {
  expect(UNPAID_ORDER_HOLD_MINUTES).toBe(60);
  expect(UNPAID_ORDER_HOLD_NOTICE).toBe("Before Stripe invoicing begins, unpaid invoice and group orders hold seats for up to 60 minutes. Invoice payment terms do not extend the hold. After it expires, ticket confirmation depends on availability.");
});
it('pages the sweep and scopes every write to one event (#524)', async () => {
  mocks.eventFindMany.mockResolvedValueOnce(Array.from({ length: 100 }, (_, id) => ({ id: `event-${id}` }))).mockResolvedValueOnce([{ id: 'last-event' }]);
  mocks.updateMany.mockResolvedValue({ count: 1 });
  const step = { run: async (_id: string, work: () => Promise<unknown>) => work() };
  expect(await (expiredTicketHolds as unknown as Sweep).fn({ step })).toEqual({ released: 101 });
  expect(mocks.updateMany).toHaveBeenCalledTimes(101);
  expect(mocks.updateMany.mock.calls.every(([query]) => typeof query.where.eventId === 'string')).toBe(true);
  expect(mocks.eventFindMany).toHaveBeenLastCalledWith({ take: 100, orderBy: { id: 'asc' }, select: { id: true }, cursor: { id: 'event-99' }, skip: 1 });
});
it('pins the full cancellation message without promising an unverified refund (#524)', () => {
  expect(CANCELLED_GROUP_PAYMENT_NOTICE).toBe('This group order is cancelled and its seats are not confirmed. If you paid, contact the organizer to check whether your refund has succeeded, is pending, or needs manual reconciliation.');
  expect(inventoryHoldCutoffs(new Date('2026-12-01T12:00:00Z'))).toEqual({ unpaidHoldCutoff: new Date('2026-12-01T11:00:00Z'), legacyHoldCutoff: new Date('2026-12-01T11:15:00Z') });
});

it('pins the Stripe invoice hold guide', () => {
  const guide = readFileSync('docs/user/organizer.md', 'utf8');
  expect(guide).toContain('Once a Stripe invoice ID is bound to the order, its seats stay held until payment or provider cancellation. A failure before binding keeps the original 60-minute hold and allows local payment or cancellation. A failure during finalization or sending keeps the bound hold for retry or cancellation. Cancelling bound seats first deletes a draft or voids an open or uncollectible invoice; if it is paid, refund the payment instead.');
  expect(guide).toContain('Cancelling bound seats first deletes a draft or voids an open or uncollectible invoice; if it is paid, refund the payment instead.');
  expect(guide).toContain('Marking an invoice uncollectible keeps its seats held; organizer cancellation must still delete the draft or confirm that Stripe has voided the invoice.');
});
