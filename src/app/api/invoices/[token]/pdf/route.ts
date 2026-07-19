/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { renderInvoicePdf } from '@/lib/invoice-pdf';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;
  const invoice = await prisma.ticketInvoice.findUnique({
    where: { accessToken: token },
    include: { ticketOrder: { include: { event: true } } },
  });
  if (!invoice) return Response.json({ error: 'Invoice not found' }, { status: 404 });

  const pdf = renderInvoicePdf({
    eventName: invoice.ticketOrder.event.name,
    brandColor: invoice.ticketOrder.event.themePrimaryColor,
    invoiceNumber: invoice.number,
    company: invoice.ticketOrder.billingCompany,
    contactName: invoice.ticketOrder.billingContactName,
    billingAddress: invoice.ticketOrder.billingAddress,
    purchaseOrderNumber: invoice.ticketOrder.purchaseOrderNumber,
    taxId: invoice.ticketOrder.taxId,
    amountCents: invoice.amountCents,
    currency: invoice.currency,
    issuedAt: invoice.issuedAt,
    dueAt: invoice.dueAt,
    paidAt: invoice.paidAt,
  });
  return new Response(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${invoice.number}.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
