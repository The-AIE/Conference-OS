/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isValidPullQuoteId } from '@/lib/pull-quotes';
import { isPublicShareIdentifier } from '@/lib/speaker-share';

/**
 * GET /api/public/quote-card-data?eventSlug=<slug>&quoteId=<id>
 *
 * Lightweight public endpoint for the edge OG route (/api/og/quote-card).
 * Returns SELECTED or PUBLISHED quotes only — candidates stay private until
 * an organizer promotes them (review-before-publish).
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const eventSlug = searchParams.get('eventSlug');
  const quoteId = searchParams.get('quoteId');

  if (!isPublicShareIdentifier(eventSlug) || !isValidPullQuoteId(quoteId)) {
    return NextResponse.json(
      { error: 'valid eventSlug and quoteId are required' },
      { status: 400 },
    );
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
    return NextResponse.json({ error: 'Quote not found' }, { status: 404 });
  }

  // Public OG only for published quotes attached to a published session.
  // SELECTED is allowed for organizer download previews (unlisted URL).
  if (quote.status === 'PUBLISHED' && !quote.session.isPublished) {
    return NextResponse.json({ error: 'Quote not found' }, { status: 404 });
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
}
