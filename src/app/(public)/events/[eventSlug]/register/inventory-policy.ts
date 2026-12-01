/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// A ceiling for every unpaid hold, including rows created before this policy.
// Single-card checkout retains its shorter Stripe deadline and webhook grace.
export const UNPAID_ORDER_HOLD_MINUTES = 60;
export const UNPAID_ORDER_HOLD_MS = UNPAID_ORDER_HOLD_MINUTES * 60 * 1000;
export const UNPAID_ORDER_HOLD_NOTICE =
  `Unpaid invoice and group orders hold seats for up to ${UNPAID_ORDER_HOLD_MINUTES} minutes. Invoice payment terms do not extend the hold. After it expires, ticket confirmation depends on availability.`;
