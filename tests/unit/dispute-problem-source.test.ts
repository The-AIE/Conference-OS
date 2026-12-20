/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { readCapture, loadInvoiceCaptures } from "@/lib/payments/invoice-capture-evidence";
import { syncDisputedGroupSeats } from "@/lib/registrations/group-seat-state";
import { DisputeProblem, disputeFailureCategory } from "@/lib/payments/dispute-failure";

it("preserves typed ownership categories from throwing helpers after wording changes", async () => {
  const capture = { paymentId: "pi_owned", chargeId: "ch_owned", invoiceId: "in_owned", ticketInvoiceId: "invoice",
    orderId: "order", eventId: "event", amountCents: 1000, currency: "usd", capturedAt: 1700000000 };
  const tx = { groupSeat: { findMany: vi.fn(async () => Array(501).fill({})) } } as unknown as Prisma.TransactionClient;
  const calls = [
    () => readCapture({ id: "wrong", action: "invoice.capture", entityType: "StripeCapture", entityId: capture.paymentId, diff: capture }),
    () => loadInvoiceCaptures(tx, capture, { amountCents: 1000, currency: "usd", ticketOrderId: "foreign",
      ticketOrder: { eventId: "event", stripeInvoiceId: "in_owned", amountCents: 1000, currency: "usd" } }),
    () => syncDisputedGroupSeats(tx, ["seat"], [], "CANCELLED"),
  ];
  for (const call of calls) {
    let failure: unknown;
    try { await call(); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(DisputeProblem);
    (failure as Error).message = "Harmless revised diagnostic";
    expect(disputeFailureCategory(failure)).toBe("ownership_evidence");
  }
  for (const message of ["Invoice capture ownership invalid", "Invoice dispute evidence invalid", "Dispute group inventory invalid"])
    expect(disputeFailureCategory(new Error(message))).toBe("unexpected");
});
