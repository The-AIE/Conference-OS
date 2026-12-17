/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ZodError } from "zod";
import { isDriverSerializationConflict } from "@/lib/serializable-retry-policy";
export type DisputeFailureCategory = "provider_shape" | "ownership_evidence" | "transaction_conflict" | "unexpected";
export class DisputeProblem extends Error {
  constructor(readonly category: DisputeFailureCategory) { super("Invoice dispute processing failed"); }
}
/** Only finite categories cross the service/route boundary; never retain raw causes. */
export function disputeFailureCategory(error: unknown): DisputeFailureCategory {
  if (error instanceof DisputeProblem) return error.category;
  if (isDriverSerializationConflict(error)) return "transaction_conflict";
  if (error instanceof ZodError) return "provider_shape";
  if (error instanceof Error && ["Invoice capture ownership invalid", "Invoice dispute evidence invalid", "Dispute group inventory invalid"].includes(error.message)) return "ownership_evidence";
  return "unexpected";
}

/** The route shares the service taxonomy while refund failures retain their marker. */
export function invoiceLifecycleFailureContext(eventType: string, error: unknown) {
  return eventType.startsWith("charge.dispute.")
    ? { code: "PAY_INVOICE_DISPUTE_FAILED", category: disputeFailureCategory(error) }
    : { code: "PAY_INVOICE_REFUND_FAILED" };
}
