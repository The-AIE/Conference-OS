/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { renderInvoicePdf } from '@/lib/invoice-pdf';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { isNextControlFlowError, parseValue } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const invoiceTokenSchema = z.string().min(8);

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:invoice-pdf', ip, 'publicBurst');
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const parsedToken = parseValue(
      invoiceTokenSchema,
      (await context.params).token
    );
    if (parsedToken instanceof Response) {
      return errorResponse('ERR_API_002', { message: 'Invoice not found' });
    }
    const token = parsedToken;

    const invoice = await prisma.ticketInvoice.findUnique({
      where: { accessToken: token },
      include: { ticketOrder: { include: { event: true } } },
    });
    if (!invoice) {
      return errorResponse('ERR_API_002', { message: 'Invoice not found' });
    }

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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
