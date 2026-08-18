/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { requireEventScopedPageAccess } from '@/lib/event-member';
import { configuredPublicOrigin } from '@/lib/speaker-share';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import {
  buildSpeakerCardStudioRow,
  isSpeakerCardCfpStatus,
  isSpeakerCardSessionType,
  uniqueSpeakerCardExportFilenames,
  type SpeakerCardStudioRow,
} from '@/lib/speaker-card-studio';
import { SpeakerCardsClient } from './speaker-cards-client';

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { name: true },
  });
  return { title: event ? `Speaker cards — ${event.name}` : 'Speaker cards' };
}

export default async function SpeakerCardsPage({ params }: Props) {
  const { slug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      scheduleStatus: true,
    },
  });
  if (!event) notFound();

  const gate = await requireEventScopedPageAccess(
    slug,
    event.id,
    'event:manage',
    'event:manage',
  );

  const schedulePublished = isSchedulePublished(event.scheduleStatus);
  const publicOrigin = configuredPublicOrigin(process.env.NEXT_PUBLIC_APP_URL);

  const [sessions, cfpReady] = await Promise.all([
    prisma.session.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        title: true,
        speakerName: true,
        speakerTitle: true,
        speakerCompany: true,
        speakerPhoto: true,
        sessionType: true,
        isPublished: true,
        startTime: true,
      },
      orderBy: { startTime: 'asc' },
    }),
    prisma.cfpSubmission.findMany({
      where: {
        eventId: event.id,
        sessionId: null,
        status: { in: ['ACCEPTED', 'CONFIRMED'] },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        jobTitle: true,
        organization: true,
        photoUrl: true,
        talkTitle: true,
        status: true,
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
  ]);

  const rows: SpeakerCardStudioRow[] = [];

  for (const session of sessions) {
    if (!isSpeakerCardSessionType(session.sessionType)) continue;
    rows.push(
      buildSpeakerCardStudioRow({
        id: session.id,
        eventSlug: event.slug,
        sessionId: session.id,
        speakerName: session.speakerName,
        speakerTitle: session.speakerTitle,
        speakerCompany: session.speakerCompany,
        speakerPhoto: session.speakerPhoto,
        sessionTitle: session.title,
        isPublished: session.isPublished,
        schedulePublished,
        publicOrigin,
      }),
    );
  }

  for (const submission of cfpReady) {
    if (!isSpeakerCardCfpStatus(submission.status)) continue;
    rows.push(
      buildSpeakerCardStudioRow({
        id: `cfp:${submission.id}`,
        eventSlug: event.slug,
        sessionId: null,
        speakerName: `${submission.firstName} ${submission.lastName}`,
        speakerTitle: submission.jobTitle,
        speakerCompany: submission.organization,
        speakerPhoto: submission.photoUrl,
        sessionTitle: submission.talkTitle,
        isPublished: false,
        schedulePublished,
        publicOrigin,
      }),
    );
  }

  const filenames = uniqueSpeakerCardExportFilenames(event.slug, rows);
  for (const row of rows) {
    const name = filenames.get(row.id);
    if (name) row.downloadName = name;
  }

  return (
    <SpeakerCardsClient
      event={event}
      cards={rows}
      readOnly={gate.readOnly}
    />
  );
}
