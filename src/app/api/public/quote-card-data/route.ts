/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { prisma } from '@/lib/db';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { isValidPullQuoteId } from '@/lib/pull-quotes';
import { isPublicShareIdentifier } from '@/lib/speaker-share';

const quoteCardQuerySchema = z.object({
  eventSlug: z.string(),
  quoteId: z.string(),
});

/**
 * GET /api/public/quote-card-data?eventSlug=<slug>&quoteId=<id>
 *
 * Lightweight public endpoint for the edge OG route (/api/og/quote-card).
 * Returns SELECTED or PUBLISHED quotes only — candidates stay private until
 * an organizer promotes them (review-before-publish).
 */
export async function GET(req: NextRequest) {
  try {
    const parsed = parseQuery(quoteCardQuerySchema, req, {
      message: 'valid eventSlug and quoteId are required',
    });
    if (parsed instanceof Response) return parsed;
    const { eventSlug, quoteId } = parsed;

    if (!isPublicShareIdentifier(eventSlug) || !isValidPullQuoteId(quoteId)) {
      return errorResponse('ERR_API_001', {
        message: 'valid eventSlug and quoteId are required',
      });
    }

    const quote = await prisma.sessionPullQuote.findFirst({
      where: {
        id: quoteId,
        event: { slug: eventSlug },
        status: { in: ['SELECTED', 'PUBLISHED'] },
      },
      select: {
        id: true,
        quoteText: true,
        speakerName: true,
        status: true,
        session: {
          select: {
            id: true,
            title: true,
            speakerName: true,
            speakerTitle: true,
            speakerCompany: true,
            isPublished: true,
          },
        },
        event: {
          select: {
            name: true,
            slug: true,
            logoUrl: true,
            themePrimaryColor: true,
            themeAccentColor: true,
            hashtag: true,
          },
        },
      },
    });

    if (!quote) {
      return errorResponse('ERR_API_002', { message: 'Quote not found' });
    }

    // Public OG only for published quotes attached to a published session.
    // SELECTED is allowed for organizer download previews (unlisted URL).
    if (quote.status === 'PUBLISHED' && !quote.session.isPublished) {
      return errorResponse('ERR_API_002', { message: 'Quote not found' });
    }

    const speakerName =
      quote.speakerName?.trim() || quote.session.speakerName || 'Speaker';

    return NextResponse.json(
      {
        quoteId: quote.id,
        quoteText: quote.quoteText,
        speakerName,
        speakerTitle: quote.session.speakerTitle,
        speakerCompany: quote.session.speakerCompany,
        sessionTitle: quote.session.title,
        eventName: quote.event.name,
        eventSlug: quote.event.slug,
        logoUrl: quote.event.logoUrl,
        themePrimaryColor: quote.event.themePrimaryColor,
        themeAccentColor: quote.event.themeAccentColor,
        hashtag: quote.event.hashtag,
        status: quote.status,
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      },
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
