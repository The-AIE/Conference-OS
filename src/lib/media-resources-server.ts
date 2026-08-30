/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { prisma } from '@/lib/db';
import {
  buildPressKitSpeakers,
  evaluateMediaResourcesAccess,
  formatPressKitDates,
  type AssembledPressKit,
  type MediaRegistrationAccessRow,
  type MediaResourcesAccessResult,
} from '@/lib/media-resources';

const SESSION_TYPES_EXCLUDED = ['BREAK', 'LUNCH', 'NETWORKING'] as const;

export async function lookupMediaRegistrationByAccessToken(
  accessToken: string
): Promise<MediaRegistrationAccessRow | null> {
  const row = await prisma.mediaRegistration.findUnique({
    where: { accessToken },
    select: {
      id: true,
      status: true,
      accessToken: true,
      revokedAt: true,
      outlet: true,
      firstName: true,
      lastName: true,
      eventId: true,
      event: { select: { id: true, slug: true, name: true } },
    },
  });
  return row;
}

export async function resolveMediaResourcesAccess(input: {
  eventSlug: string;
  accessToken: string;
}): Promise<MediaResourcesAccessResult> {
  const registration = await lookupMediaRegistrationByAccessToken(
    input.accessToken
  );
  return evaluateMediaResourcesAccess({
    accessToken: input.accessToken,
    eventSlug: input.eventSlug,
    registration,
  });
}

export async function assembleEventPressKit(
  eventId: string
): Promise<AssembledPressKit | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      pressKitBoilerplate: true,
      startDate: true,
      endDate: true,
      timezone: true,
      scheduleStatus: true,
      logoUrl: true,
      bannerUrl: true,
      websiteUrl: true,
      xHandle: true,
      linkedinUrl: true,
      hashtag: true,
      venue: {
        select: {
          name: true,
          address: true,
          city: true,
          state: true,
          zip: true,
          country: true,
        },
      },
      mediaResourceFiles: {
        where: { isPublished: true },
        orderBy: { uploadedAt: 'desc' },
        select: {
          id: true,
          url: true,
          filename: true,
          kind: true,
        },
      },
      sessions: {
        where: {
          isPublished: true,
          sessionType: { notIn: [...SESSION_TYPES_EXCLUDED] },
        },
        select: {
          id: true,
          title: true,
          sessionType: true,
          startTime: true,
          endTime: true,
          speakerName: true,
          speakerTitle: true,
          speakerCompany: true,
          speakerBio: true,
          speakerPhoto: true,
          speakers: {
            orderBy: { displayOrder: 'asc' },
            select: {
              name: true,
              title: true,
              company: true,
              imageUrl: true,
              bio: true,
            },
          },
        },
        orderBy: { startTime: 'asc' },
      },
    },
  });

  if (!event) return null;

  const speakers = buildPressKitSpeakers({
    sessions: event.sessions,
    scheduleStatus: event.scheduleStatus,
    eventStart: event.startDate,
    eventEnd: event.endDate,
  });

  return {
    eventName: event.name,
    eventSlug: event.slug,
    datesLabel: formatPressKitDates(
      event.startDate,
      event.endDate,
      event.timezone
    ),
    timezone: event.timezone,
    venue: event.venue,
    brand: {
      logoUrl: event.logoUrl,
      bannerUrl: event.bannerUrl,
      websiteUrl: event.websiteUrl,
      xHandle: event.xHandle,
      linkedinUrl: event.linkedinUrl,
      hashtag: event.hashtag,
    },
    description: event.description,
    boilerplate: event.pressKitBoilerplate,
    speakers,
    files: event.mediaResourceFiles,
  };
}
