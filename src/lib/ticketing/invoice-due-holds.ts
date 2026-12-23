/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** Only the exact opt-in enables finite invoice reservation reads. */
export function invoiceDueDateHoldsEnabled(): boolean {
  return process.env.STRIPE_INVOICE_DUE_DATE_HOLDS === 'true';
}
