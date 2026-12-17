/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { createLogger } from "@/lib/logger";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { handlePaymentLifecycleEvent as legacy, createPrismaPaymentStateStore, type PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { stripeDisputeId, stripeObjectId } from "./stripe-object-id";
import { refundSchema } from "./invoice-refund-outcome";
import { createInvoiceRefundStore, type InvoiceRefundStore, type RefundReason } from "./invoice-refund-store";
import type { InvoiceCapture } from "./invoice-capture-evidence";
import { createInvoiceDisputeStore, disputeSchema, type InvoiceDisputeStore } from "./dispute-state";
import { DisputeProblem, disputeFailureCategory } from "./dispute-failure";
export { isKnownStripeWebhookEventType, isPaymentLifecycleEventType } from "@/lib/registration-payment-state";

type Reader = {
  retrieveRefund(id: string): Promise<unknown>;
  retrieveCharge(id: string): Promise<unknown>;
  listInvoicePayments?(paymentId: string): Promise<unknown>;
  listRefunds?(chargeId: string, after?: string): Promise<unknown>;
};
type Input = Omit<Parameters<typeof legacy>[0], "stripe"> & {
  stripe?: Reader & Partial<Pick<NonNullable<Parameters<typeof legacy>[0]["stripe"]>, "retrieveDispute">>;
  invoiceRefundStore?: InvoiceRefundStore;
  invoiceDisputeStore?: InvoiceDisputeStore;
  onTransitionsCommitted?: (transitions: PaymentLifecycleResult["transitions"]) => void | Promise<void>;
};
const log = createLogger("invoice-refund");
const chargeSchema = z.object({
  id: z.string(), payment_intent: z.unknown(), invoice: z.unknown().optional(),
  amount: z.number().int().nonnegative().safe(), amount_captured: z.number().int().nonnegative().safe(),
  currency: z.string(), paid: z.literal(true), captured: z.literal(true), refunds: z.unknown().optional(),
});
const batchSchema = z.object({ data: z.array(z.unknown()), has_more: z.boolean() });
const empty = (): PaymentLifecycleResult => ({ handled: true, replayed: false, transitions: [], audits: 0 });
class RefundProblem extends Error {
  constructor(readonly reason: RefundReason) { super("Invoice refund processing failed"); }
}
function problem(reason: RefundReason): never { throw new RefundProblem(reason); }
function defaultReader(): Reader {
  return {
    retrieveRefund: id => stripe.refunds.retrieve(id),
    retrieveCharge: id => stripe.charges.retrieve(id),
    listInvoicePayments: payment_intent => stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent }, limit: 2 }),
    listRefunds: (charge, after) => stripe.refunds.list({ charge, limit: 100, ...(after ? { starting_after: after } : {}) }),
  };
}

/** Publication is best effort after commit; a cache failure never retries a payment write. */
async function publish(input: Input, transitions: PaymentLifecycleResult["transitions"]) {
  if (!transitions.length) return;
  try { await input.onTransitionsCommitted?.(transitions); } catch {
    // The cache's normal expiry is the fallback. The observation remains committed.
    log.error("Committed payment transition publication failed", undefined, { code: "PAY_TRANSITION_PUBLICATION_FAILED" });
  }
}
async function applyLegacy(input: Input) {
  const result = await legacy(input as Parameters<typeof legacy>[0]);
  await publish(input, result.transitions);
  return result;
}

/** Flag-off delegates with the original input; no new reader, store, or claim is touched. */
export async function handlePaymentLifecycleEvent(input: Input): Promise<PaymentLifecycleResult> {
  if (invoiceDueDateHoldsEnabled() && ["charge.dispute.created", "charge.dispute.closed"].includes(input.event.type)) {
    try {
      if (input.store && !input.invoiceDisputeStore) throw new DisputeProblem("ownership_evidence");
      const store = input.invoiceDisputeStore ?? createInvoiceDisputeStore(prisma);
      const id = stripeDisputeId(input.event.data.object);
      if (!id) throw new DisputeProblem("provider_shape");
      const reader = input.stripe ?? { ...defaultReader(), retrieveDispute: (id: string) => stripe.disputes.retrieve(id) };
      if (!reader.retrieveDispute) throw new DisputeProblem("ownership_evidence");
      const dispute = disputeSchema.parse(await reader.retrieveDispute(id));
      const chargeId = stripeObjectId(dispute.charge, "ch");
      if (dispute.id !== id || (dispute.charge != null && !chargeId)) throw new DisputeProblem("provider_shape");
      const charge = chargeId ? await reader.retrieveCharge(chargeId) : null;
      const result = await store.apply(dispute, charge, input.event.id, input.event.type, async (paymentId: string) => {
        if (!reader.listInvoicePayments) throw new DisputeProblem("ownership_evidence");
        return reader.listInvoicePayments(paymentId);
      });
      if (!result) {
        // apply has validated every supplied identity and local invoice claim.
        // Preserve explicit null; only an omitted dispute PI inherits the Charge PI.
        const legacyPaymentId = dispute.payment_intent === undefined
          ? stripeObjectId((charge as { payment_intent?: unknown } | null)?.payment_intent, "pi")
          : stripeObjectId(dispute.payment_intent, "pi");
        const legacyInput = { ...input, stripe: { ...reader, retrieveDispute: async () => ({ ...dispute,
          charge: chargeId, payment_intent: legacyPaymentId }), retrieveCharge: async () => charge } };
        // Registration ownership authorizes routing, not restoration. Require a
        // fully held canonical Charge before the legacy writer can thaw a seat.
        const paymentId = stripeObjectId(dispute.payment_intent, "pi")
          ?? stripeObjectId((charge as { payment_intent?: unknown } | null)?.payment_intent, "pi");
        if (paymentId && ["won", "warning_closed"].includes(dispute.status)) {
          const funding = chargeSchema.extend({ amount: z.number().int().positive().safe(),
            amount_refunded: z.literal(0), refunded: z.literal(false) }).safeParse(charge);
          if (!funding.success || funding.data.amount_captured !== funding.data.amount ||
            funding.data.currency !== dispute.currency) throw new DisputeProblem("ownership_evidence");
        }
        return await applyLegacy(legacyInput);
      }
      await publish(input, result.transitions);
      return result;
    } catch (error) {
      const category = disputeFailureCategory(error);
      log.error("Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category });
      throw new DisputeProblem(category);
    }
  }
  if (!invoiceDueDateHoldsEnabled() || !["charge.refunded", "refund.created", "refund.updated", "refund.failed"].includes(input.event.type)) {
    return applyLegacy(input);
  }
  try {
    // A partial injection must fail closed rather than quietly routing through root Prisma.
    if (input.store && !input.invoiceRefundStore) problem("refund_application_failed");
    const store = input.invoiceRefundStore ?? createInvoiceRefundStore(prisma);
    const reader = input.stripe ?? defaultReader();
    return await applyBatch(input, store, reader);
  } catch {
    log.error("Invoice refund processing failed", undefined, { code: "PAY_INVOICE_REFUND_FAILED" });
    throw new Error("Invoice refund processing failed");
  }
}

async function applyBatch(input: Input, store: InvoiceRefundStore, reader: Reader): Promise<PaymentLifecycleResult> {
  const isCharge = input.event.type === "charge.refunded";
  const objectId = stripeObjectId(input.event.data.object, isCharge ? "ch" : "re");
  if (!stripeObjectId(input.event.id, "evt") || !objectId) {
    await store.review(input.event.id, "refund_identity_invalid");
    log.error("Invoice refund requires review", undefined, { code: "PAY_REFUND_UNMAPPED", reason: "refund_identity_invalid" });
    problem("refund_identity_invalid");
  }
  const providerRead = async (read: () => Promise<unknown>) => {
    try { return await read(); } catch { return problem("refund_provider_failed"); }
  };
  const charges = new Map<string, unknown>();
  const readCharge = async (id: string) => {
    if (!charges.has(id)) charges.set(id, await providerRead(() => reader.retrieveCharge(id)));
    return charges.get(id);
  };
  const discover = async (chargeId: string): Promise<unknown[]> => {
    const charge = await readCharge(chargeId);
    if (stripeObjectId(charge, "ch") !== chargeId) problem("refund_identity_invalid");
    const embedded = batchSchema.safeParse((charge as { refunds?: unknown }).refunds);
    if (embedded.success && !embedded.data.has_more) return embedded.data.data;
    if (!reader.listRefunds) problem("refund_batch_incomplete");
    const ids: unknown[] = [], cursors = new Set<string>();
    let after: string | undefined;
    for (;;) {
      const page = batchSchema.parse(await reader.listRefunds(chargeId, after));
      ids.push(...page.data);
      if (!page.has_more) return ids;
      const cursor = stripeObjectId(page.data.at(-1), "re");
      if (!cursor || cursors.has(cursor)) problem("refund_batch_incomplete");
      cursors.add(cursor); after = cursor;
    }
  };
  const ids = isCharge ? await discover(objectId) : [objectId];
  if (!ids.length) problem("refund_batch_incomplete");
  const result = empty();
  let failed = false;
  let historical = false;
  let captured = false;
  let trackedResolved = false;
  const review = async (...args: Parameters<InvoiceRefundStore["review"]>) => {
    try { await store.review(...args); } catch {
      // Preserve the retryable batch failure while still attempting later valid items.
      failed = true;
      log.error("Invoice refund diagnostic persistence failed", undefined, {
        code: "PAY_INVOICE_REFUND_FAILED", reason: "refund_application_failed",
      });
    }
  };
  // Invalid members still get a durable diagnostic; valid identities are sorted and deduplicated.
  const parsed = ids.map(id => stripeObjectId(id, "re"));
  if (parsed.some(id => !id)) {
    await review(`${input.event.id}:invalid`, "refund_identity_invalid");
    log.error("Invoice refund requires review", undefined, { code: "PAY_REFUND_UNMAPPED", reason: "refund_identity_invalid" });
    failed = true;
  }
  for (const refundId of [...new Set(parsed.filter((id): id is string => id !== null))].sort()) {
    let capture: InvoiceCapture | undefined;
    let candidates: string[] = [];
    try {
      const parsedRefund = refundSchema.safeParse(await providerRead(() => reader.retrieveRefund(refundId)));
      if (!parsedRefund.success || parsedRefund.data.id !== refundId) problem("refund_identity_invalid");
      const refund = parsedRefund.data;
      const chargeId = stripeObjectId(refund.charge, "ch");
      const paymentId = stripeObjectId(refund.payment_intent, "pi");
      if (!chargeId || (refund.payment_intent != null && !paymentId) || (isCharge && chargeId !== objectId)) problem("refund_identity_invalid");
      const rawCharge = await readCharge(chargeId);
      const chargePayment = stripeObjectId((rawCharge as { payment_intent?: unknown } | null)?.payment_intent, "pi");
      if (stripeObjectId(rawCharge, "ch") !== chargeId || !chargePayment || (paymentId && paymentId !== chargePayment)) problem("refund_identity_invalid");
      const rawInvoice = (rawCharge as { invoice?: unknown }).invoice;
      const invoiceId = stripeObjectId(rawInvoice, "in");
      if (rawInvoice != null && !invoiceId) problem("refund_identity_invalid");
      const found = await store.findCapture({ paymentId: paymentId ?? chargePayment, chargeId, refundId, invoiceId });
      candidates = found.candidateRegistrationIds;
      if (found.tracked && !found.capture) {
        if (input.invoiceRefundStore && !input.store) problem("refund_application_failed");
        const lifecycle = input.store ?? createPrismaPaymentStateStore();
        const pending = await lifecycle.findPendingRefund(refundId);
        if (!pending || found.tracked.stripeRefundId !== refundId || pending.stripeRefundId !== refundId || pending.subjectKind !== found.tracked.subjectKind ||
          pending.subjectId !== found.tracked.subjectId || pending.eventId !== found.tracked.eventId) problem("refund_identity_invalid");
        // Use the existing atomic terminal/activity resolver, never aggregate seat handling.
        if (pending.status === "PENDING" && ["succeeded", "failed", "canceled"].includes(refund.status)) {
          trackedResolved = await lifecycle.resolvePendingRefund({ stripeRefundId: refundId,
            status: refund.status === "succeeded" ? "SUCCEEDED" : "FAILED",
            lastError: refund.status === "succeeded" ? null : `refund_${refund.status}` }) || trackedResolved;
        }
        continue;
      }
      if (found.historical) {
        if (input.invoiceRefundStore && !input.store) problem("refund_application_failed");
        // The historical door retains the existing aggregate/full-charge semantics.
        // Invoice capture ownership never passes through that door.
        historical = true;
        continue;
      }
      if (!found.capture) problem("refund_capture_missing");
      capture = found.capture;
      captured = true;
      const charge = chargeSchema.safeParse(await readCharge(chargeId));
      if (!charge.success || stripeObjectId(charge.data.id, "ch") !== capture.chargeId ||
        stripeObjectId(charge.data.payment_intent, "pi") !== capture.paymentId ||
        (charge.data.invoice != null && stripeObjectId(charge.data.invoice, "in") !== capture.invoiceId) ||
        charge.data.amount !== capture.amountCents || charge.data.amount_captured !== capture.amountCents ||
        charge.data.currency !== capture.currency) problem("refund_identity_invalid");
      const disputed = (rawCharge as { disputed?: unknown }).disputed === true;
      // Stripe snapshots cannot prove a closed inventory at claim time: a successful
      // sibling can appear after any read and before its webhook reaches our ledger.
      // Until an owner-approved closure protocol exists, persist observations and
      // dispute vetoes but never pass a snapshot as restoration authorization (#665).
      const applied = await store.apply(capture, refund, input.event.id, disputed ? { disputed: true } : {});
      if (applied.transitions.length) {
        result.transitions.push(...applied.transitions);
        // apply resolves only after commit. Publish before any later batch member can fail.
        await publish(input, applied.transitions);
      }
      if (applied.applied) {
        result.audits++;
        if (refund.status === "failed" || refund.status === "canceled") log.error("Invoice refund requires reconciliation", undefined, {
          code: "PAY_INVOICE_REFUND_FAILED", reason: `refund_${refund.status}`, ticketInvoiceId: capture.ticketInvoiceId,
        });
      }
    } catch (error) {
      failed = true;
      const reason = error instanceof RefundProblem ? error.reason : "refund_application_failed";
      await review(`${input.event.id}:${refundId}`, reason, capture, candidates);
      log.error("Invoice refund requires review", undefined, { code: "PAY_REFUND_UNMAPPED", reason,
        ...(capture ? { ticketInvoiceId: capture.ticketInvoiceId } : {}), candidateRegistrationIds: candidates });
    }
  }
  if (failed || (historical && captured)) problem("refund_application_failed");
  if (historical) return applyLegacy(input);
  result.replayed = result.audits === 0 && result.transitions.length === 0 && !trackedResolved;
  return result;
}
