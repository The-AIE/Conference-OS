/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("cold-loads capture schemas with the dependency-free Stripe parser", () => {
  const script = `
    const assert = require('node:assert/strict');
    const { captureSchema } = require('./src/lib/payments/invoice-capture-evidence.ts');
    const data = { invoiceId: 'in_fixture', paymentId: 'pi_fixture', chargeId: 'ch_fixture',
      ticketInvoiceId: 'invoice', orderId: 'order', eventId: 'event',
      amountCents: 2000, currency: 'usd', capturedAt: 1700000000 };
    assert.deepEqual(captureSchema.parse(data), data);
    for (const field of ['invoiceId', 'paymentId', 'chargeId']) {
      for (const value of ['bad', 'pi_bad\\n', 'private@example.com']) {
        assert.equal(captureSchema.safeParse({ ...data, [field]: value }).success, false);
      }
    }
    assert.equal(captureSchema.safeParse({ ...data, capturedAt: Date.now() }).success, false);
    process.stdout.write('cold capture passed\\n');
  `;
  expect(execFileSync(process.execPath, ["--import", "tsx", "-e", script], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  })).toBe("cold capture passed\n");
});
