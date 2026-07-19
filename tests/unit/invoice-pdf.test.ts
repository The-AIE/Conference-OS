/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { renderInvoicePdf } from '@/lib/invoice-pdf';

describe('invoice PDF', () => {
  it('renders a valid, token-safe invoice snapshot', () => {
    const pdf = renderInvoicePdf({
      eventName: 'AI Native Conference',
      invoiceNumber: 'INV-20260719-TEST',
      company: 'Acme (AI) \\ Labs',
      contactName: 'Ada Lovelace',
      billingAddress: '1 Main Street\nRaleigh, NC 27601',
      purchaseOrderNumber: 'PO-42',
      taxId: 'US-123',
      amountCents: 125_00,
      currency: 'usd',
      issuedAt: new Date('2026-07-19T00:00:00Z'),
      dueAt: new Date('2026-08-18T00:00:00Z'),
      paidAt: null,
    });
    const content = pdf.toString('binary');
    expect(content.startsWith('%PDF-1.4')).toBe(true);
    expect(content).toContain('INV-20260719-TEST');
    expect(content).toContain('Amount due: $125.00');
    expect(content).toContain('Acme \\(AI\\) \\\\ Labs');
    expect(content).toContain('xref');
    expect(content.endsWith('%%EOF\n')).toBe(true);
  });
});
