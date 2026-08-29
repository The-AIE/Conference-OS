/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type {
  Prisma,
  VirtualSessionStatus,
  WebinarProvider,
} from '@prisma/client';

/**
 * Exact database projection for the organizer virtual manager. Event name and
 * feature flags are used by the Server Component but are intentionally omitted
 * from the client DTO below.
 */
export const VIRTUAL_MANAGER_EVENT_SELECT = {
  id: true,
  name: true,
  slug: true,
  features: true,
  sessions: {
    select: {
      id: true,
      title: true,
      speakerName: true,
      startTime: true,
      endTime: true,
      isPublished: true,
      virtualSession: {
        select: {
          id: true,
          provider: true,
          externalId: true,
          joinUrl: true,
          hostUrl: true,
          registrationUrl: true,
          streamKey: true,
          streamUrl: true,
          youtubeVideoId: true,
          youtubeStreamKey: true,
          recordingUrl: true,
          status: true,
          attendeeCount: true,
          peakConcurrent: true,
          avgWatchTime: true,
          updatedAt: true,
        },
      },
    },
    orderBy: { startTime: 'asc' },
  },
} satisfies Prisma.EventSelect;

export type VirtualManagerEventSource = Prisma.EventGetPayload<{
  select: typeof VIRTUAL_MANAGER_EVENT_SELECT;
}>;

export type VirtualManagerEvent = {
  id: string;
  slug: string;
  sessions: Array<{
    id: string;
    title: string;
    speakerName: string | null;
    startTime: string;
    endTime: string;
    isPublished: boolean;
    virtualSession: {
      id: string;
      provider: WebinarProvider;
      externalId: string | null;
      joinUrl: string | null;
      hostUrl: string | null;
      registrationUrl: string | null;
      streamKey: string | null;
      streamUrl: string | null;
      youtubeVideoId: string | null;
      youtubeStreamKey: string | null;
      recordingUrl: string | null;
      status: VirtualSessionStatus;
      attendeeCount: number | null;
      peakConcurrent: number | null;
      avgWatchTime: number | null;
      updatedAt: string;
    } | null;
  }>;
};

/**
 * Build the plain, allowlisted value that crosses the Server/Client boundary.
 * Keep this explicit: object spreads can silently expose newly added columns.
 */
export function toVirtualManagerEvent(
  event: VirtualManagerEventSource
): VirtualManagerEvent {
  return {
    id: event.id,
    slug: event.slug,
    sessions: event.sessions.map((session) => ({
      id: session.id,
      title: session.title,
      speakerName: session.speakerName,
      startTime: session.startTime.toISOString(),
      endTime: session.endTime.toISOString(),
      isPublished: session.isPublished,
      virtualSession: session.virtualSession
        ? {
            id: session.virtualSession.id,
            provider: session.virtualSession.provider,
            externalId: session.virtualSession.externalId,
            joinUrl: session.virtualSession.joinUrl,
            hostUrl: session.virtualSession.hostUrl,
            registrationUrl: session.virtualSession.registrationUrl,
            streamKey: session.virtualSession.streamKey,
            streamUrl: session.virtualSession.streamUrl,
            youtubeVideoId: session.virtualSession.youtubeVideoId,
            youtubeStreamKey: session.virtualSession.youtubeStreamKey,
            recordingUrl: session.virtualSession.recordingUrl,
            status: session.virtualSession.status,
            attendeeCount: session.virtualSession.attendeeCount,
            peakConcurrent: session.virtualSession.peakConcurrent,
            avgWatchTime: session.virtualSession.avgWatchTime,
            updatedAt: session.virtualSession.updatedAt.toISOString(),
          }
        : null,
    })),
  };
}
