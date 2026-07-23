/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  buildPullQuoteCardUrls,
  pullQuotePublicOrigin,
} from '@/lib/pull-quotes';
import { PullQuotesClient } from './pull-quotes-client';

export default async function PullQuotesPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const gate = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const sessions = await prisma.session.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      title: true,
      speakerName: true,
      startTime: true,
      recordingUrl: true,
      description: true,
      pullQuotes: {
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          quoteText: true,
          speakerName: true,
          status: true,
          source: true,
          sourceExcerpt: true,
          displayOrder: true,
          publishedAt: true,
          updatedAt: true,
        },
      },
    },
    orderBy: { startTime: 'asc' },
  });

  const origin = pullQuotePublicOrigin();

  const rows = sessions.map((s) => ({
    id: s.id,
    title: s.title,
    speakerName: s.speakerName,
    startTime: s.startTime.toISOString(),
    hasRecording: Boolean(s.recordingUrl),
    hasDescription: Boolean(s.description && s.description.length >= 80),
    quotes: s.pullQuotes.map((q) => {
      const urls = buildPullQuoteCardUrls(origin, event.slug, q.id);
      return {
        id: q.id,
        quoteText: q.quoteText,
        speakerName: q.speakerName,
        status: q.status,
        source: q.source,
        sourceExcerpt: q.sourceExcerpt,
        displayOrder: q.displayOrder,
        publishedAt: q.publishedAt?.toISOString() ?? null,
        updatedAt: q.updatedAt.toISOString(),
        cardImageUrl: urls.cardImage,
        downloadName: urls.downloadName,
      };
    }),
  }));

  return (
    <PullQuotesClient
      event={event}
      sessions={rows}
      readOnly={gate.readOnly}
    />
  );
}
