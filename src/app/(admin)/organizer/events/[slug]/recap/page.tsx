/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from 'next/navigation';
import { FileText } from 'lucide-react';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import RecapManagerClient from './recap-manager-client';

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { name: true },
  });
  return { title: event ? `Recap — ${event.name}` : 'Recap' };
}

export default async function OrganizerRecapPage({ params }: Props) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const sessions = await prisma.session.findMany({
    where: { eventId: event.id, isPublished: true },
    select: {
      id: true,
      title: true,
      speakerName: true,
      sessionType: true,
      recordingUrl: true,
      recapSummary: true,
      newsletterSummary: true,
      recapAiGeneratedAt: true,
      recapPublished: true,
      track: { select: { name: true } },
    },
    orderBy: { startTime: 'asc' },
  });

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
          <FileText className="size-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Recap Manager
          </h1>
          <p className="text-sm text-muted-foreground">
            Generate AI session recaps and newsletter blocks, edit them, then
            publish. Nothing goes live until you approve it.
          </p>
        </div>
      </div>

      <RecapManagerClient
        eventSlug={event.slug}
        sessions={sessions.map((s) => ({
          id: s.id,
          title: s.title,
          speakerName: s.speakerName,
          sessionType: s.sessionType,
          hasRecording: Boolean(s.recordingUrl),
          recapSummary: s.recapSummary,
          newsletterSummary: s.newsletterSummary,
          recapAiGeneratedAt: s.recapAiGeneratedAt?.toISOString() ?? null,
          recapPublished: s.recapPublished,
          trackName: s.track?.name ?? null,
        }))}
      />
    </div>
  );
}
