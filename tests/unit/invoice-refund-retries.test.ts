/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stripeObjectId } from '@/lib/payments/stripe-object-id';

const calls = vi.hoisted(() => ({ db: 0, create: 0 }));

vi.mock('@/lib/db', () => ({
  prisma: new Proxy({}, { get() { calls.db += 1; throw new Error('flag-off database access'); } }),
}));

vi.mock('@/lib/stripe', () => ({
  stripe: { refunds: { create: () => { calls.create += 1; throw new Error('flag-off provider access'); } } },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { retryDueInvoiceRefunds } from '@/lib/payments/invoice-refund-retries';

describe('invoice refund retry flag', () => {
  beforeEach(() => {
    calls.db = 0;
    calls.create = 0;
    vi.unstubAllEnvs();
    delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS;
  });

  it.each([undefined, 'false', '', 'TRUE'])('flag %s does not call the provider or write rows', async (flag) => {
    if (flag === undefined) delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS;
    else vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
    await expect(retryDueInvoiceRefunds()).resolves.toEqual({ attempted: 0 });
    expect(calls.create).toBe(0);
    expect(calls.db).toBe(0);
  });
});

describe('stripeObjectId values used by the refund sweep', () => {
  it.each([
    ['pi', 'pi_due_1', true],
    ['pi', 'pi_test_1', true],
    ['re', 're_retry_1', true],
    ['re', 're_pending_0', true],
    ['in', 'in_due_1', true],
    ['pi', 're_due_1', false],
    ['re', 'pi_due_1', false],
    ['in', 'cs_test_1', false],
    ['pi', 'pi_', false],
    ['pi', 'not-a-pi', false],
    ['re', 'uncreated:registration-1', false],
  ] as const)('prefix %s accepts %s only when it is that object id', (prefix, value, accepted) => {
    expect(stripeObjectId(value, prefix)).toBe(accepted ? value : null);
    expect(stripeObjectId({ id: value }, prefix)).toBe(accepted ? value : null);
  });
});
