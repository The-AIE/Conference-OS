/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Server loader for recording-backed event pages (see src/lib/recording-event.ts).
 * Only COMPLETED events are checked, so upcoming and live event pages pay
 * nothing for it.
 */
import { prisma } from '@/lib/db';
import { recordingYoutubeId } from '@/lib/recording-event';

export type RecordingEventSession = {
  youtubeId: string;
  speakerName: string | null;
  speakerCompany: string | null;
  tags: string[];
  slidesUrl: string | null;
};

export async function loadRecordingEventSession(event: {
  id: string;
  status: string;
}): Promise<RecordingEventSession | null> {
  if (event.status !== 'COMPLETED') return null;
  const [sessionCount, sessions] = await Promise.all([
    prisma.session.count({ where: { eventId: event.id } }),
    prisma.session.findMany({
      where: {
        eventId: event.id,
        isPublished: true,
        virtualSession: { is: { youtubeVideoId: { not: null } } },
      },
      select: {
        speakerName: true,
        speakerCompany: true,
        tags: true,
        slidesUrl: true,
        virtualSession: { select: { youtubeVideoId: true } },
      },
      take: 1,
    }),
  ]);
  const youtubeId = recordingYoutubeId({ status: event.status, sessionCount, sessions });
  const session = sessions[0];
  if (!youtubeId || !session) return null;
  return {
    youtubeId,
    speakerName: session.speakerName,
    speakerCompany: session.speakerCompany,
    tags: session.tags,
    slidesUrl: session.slidesUrl,
  };
}
