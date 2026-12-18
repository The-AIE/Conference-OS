/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { DisputeProblem } from "./dispute-failure";
import { stripeObjectId } from "./stripe-object-id";

const identitySchema = z.object({ id: z.string(), payment_intent: z.unknown().optional(), invoice: z.unknown().optional() });
export const disputeChargeSchema = identitySchema.extend({
  amount: z.number().int().positive().safe(), amount_captured: z.number().int().positive().safe(),
  currency: z.string().regex(/^[a-z]{3}$/), paid: z.literal(true), captured: z.literal(true),
  amount_refunded: z.number().int().nonnegative().safe(), refunded: z.boolean(),
});

/** Validate every supplied identity before routing or replay; missing fields do not override evidence. */
export function normalizeDisputeCharge(dispute: { charge?: unknown; payment_intent?: unknown }, input: unknown) {
  const invalid = () => new DisputeProblem("ownership_evidence");
  const charge = identitySchema.nullable().parse(input);
  const chargeId = stripeObjectId(dispute.charge, "ch");
  if ((dispute.charge != null && !chargeId) || (charge !== null && (!chargeId || charge.id !== chargeId)) || (chargeId && !charge)) throw invalid();
  for (const value of [charge?.payment_intent, dispute.payment_intent]) {
    if (value != null && !stripeObjectId(value, "pi")) throw invalid();
  }
  const chargePayment = stripeObjectId(charge?.payment_intent, "pi");
  const disputePayment = stripeObjectId(dispute.payment_intent, "pi");
  if (chargePayment && disputePayment && chargePayment !== disputePayment) throw invalid();
  const invoiceId = stripeObjectId(charge?.invoice, "in");
  if (charge?.invoice != null && !invoiceId) throw invalid();
  return { chargeId, paymentId: chargePayment ?? disputePayment, invoiceId };
}

/** Malformed or incomplete funding remains retryable; valid permanent evidence is manual-only. */
export function legacyRestorationEvidence(input: unknown, currency: string) {
  const parsed = disputeChargeSchema.safeParse(input);
  if (!parsed.success || parsed.data.amount_captured !== parsed.data.amount || parsed.data.amount_refunded > parsed.data.amount) {
    throw new DisputeProblem("ownership_evidence");
  }
  const charge = parsed.data;
  return charge.amount_refunded > 0 || charge.refunded || charge.currency !== currency;
}
