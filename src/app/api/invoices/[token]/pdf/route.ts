/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { renderInvoicePdf } from '@/lib/invoice-pdf';

export const dynamic = 'force-dynamic';

// In-memory rate limit: 20 requests/min/IP. Resets on redeploy — fine for
// this endpoint's threat model (token probing / residual cuid enumeration),
// not a durable rate limiter. Matches validate-discount / subscribe pattern.
// Issue #507: PDF route previously had no rate limit while gating billing PII.
const hits = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 60_000;
const LIMIT = 20;

function clientIp(request: Request): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    'unknown'
  );
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now > entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > LIMIT;
}

/** Test-only: clear the in-memory rate-limit map. */
export function __resetInvoicePdfRateLimitForTests() {
  hits.clear();
}

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const ip = clientIp(request);
  if (isRateLimited(ip)) {
    return Response.json(
      { error: 'Too many requests. Try again in a minute.' },
      { status: 429 }
    );
  }

  const { token } = await context.params;
  if (!token || typeof token !== 'string' || token.length < 8) {
    return Response.json({ error: 'Invoice not found' }, { status: 404 });
  }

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
