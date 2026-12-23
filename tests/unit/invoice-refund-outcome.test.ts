/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from "vitest";
import { refundTransition } from "@/lib/payments/invoice-refund-outcome";

const statuses = ["pending", "requires_action", "succeeded", "failed", "canceled"] as const;
const permitted = [
  [false, true, true, true, true],
  [true, false, true, true, true],
  [false, false, false, true, true],
  [false, false, false, false, false],
  [false, false, false, false, false],
];
for (const [i, from] of statuses.entries()) {
  for (const [j, to] of statuses.entries()) {
    it(`permits ${from} -> ${to} exactly when the transition table allows it`, () => {
      expect(refundTransition(from, to)).toBe(permitted[i][j]);
    });
  }
}
it.each(statuses)("accepts an initial %s observation", status => {
  expect(refundTransition(null, status)).toBe(true);
});
