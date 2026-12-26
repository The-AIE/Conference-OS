/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { sessionBoundToTalk } from "@/lib/speaker-talk-identity";
import { prisma } from "@/lib/db";
import { isSessionWithinEventWindow } from "@/lib/schedule-editor";
import {
  linkedSpeakerProfile,
  resolveSpeakerDisplay,
  speakerProfileSources,
  firstPublicSpeakerSnapshot,
  speakerSnapshot,
  type LinkedSpeakerProfiles,
} from "@/lib/speaker-display";

/**
 * Site-wide speaker directory: one card per speaker across all published
 * events, deduped by lowercase name. Org/title/photo/socials prefer the
 * first non-null cfpSubmission (or session photo) encountered while
 * walking sessions newest-first.
 */

export interface DirectoryTalk {
  sessionId: string;
  title: string;
  year: number;
  eventName: string;
  eventSlug: string;
  sessionType: string;
}

export interface DirectorySpeaker {
  name: string;
  photo: string | null;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  youtubeUrl: string | null;
  websiteUrl: string | null;
  talks: DirectoryTalk[];
  totalAppearances: number;
}

/** Minimal session shape required to build the directory (testable). */
export interface DirectorySessionInput {
  id: string;
  title: string;
  speakerName: string | null;
  speakerPhoto: string | null;
  /**
   * Linked account whose non-empty valid UserProfile fields take precedence over the stored
   * snapshot.
   */
  speakerClerkUserId?: string | null;
  sessionType: string;
  event: {
    name: string;
    slug: string;
    startDate: Date;
  };
  cfpSubmission: {
    organization: string | null;
    jobTitle: string | null;
    photoUrl: string | null;
    linkedinUrl: string | null;
    xHandle: string | null;
    youtubeUrl: string | null;
    websiteUrl: string | null;
  } | null;
}

/**
 * Group published sessions into directory speakers, deduped by lowercase
 * name. Sessions should already be ordered newest-first so the first
 * non-null photo/org/title/social wins as "current" profile data.
 */
export function buildDirectorySpeakers(
  sessions: DirectorySessionInput[],
  profiles?: LinkedSpeakerProfiles
): DirectorySpeaker[] {
  const groups = new Map<string, DirectorySessionInput[]>();
  for (const session of sessions) {
    if (!session.speakerName) continue;
    const key = session.speakerName.toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(session);
    groups.set(key, group);
  }

  return Array.from(groups.values(), (group) => {
    const { sources, linkedId, conflict } = speakerProfileSources(group, (s) => s.speakerClerkUserId);
    const snapshot = firstPublicSpeakerSnapshot(sources.map((session) => {
      const proposal = conflict ? null : session.cfpSubmission;
      return speakerSnapshot({
        photo: session.speakerPhoto ?? proposal?.photoUrl ?? null,
        company: proposal?.organization ?? null,
        jobTitle: proposal?.jobTitle ?? null,
        linkedinUrl: proposal?.linkedinUrl ?? null,
        xHandle: proposal?.xHandle ?? null,
        youtubeUrl: proposal?.youtubeUrl ?? null,
        websiteUrl: proposal?.websiteUrl ?? null,
      });
    }));
    const display = resolveSpeakerDisplay(snapshot, linkedSpeakerProfile(profiles, linkedId));
    return {
      name: group[0]!.speakerName!,
      photo: display.photo,
      organization: display.company,
      jobTitle: display.jobTitle,
      linkedinUrl: display.linkedinUrl,
      xHandle: display.xHandle,
      youtubeUrl: display.youtubeUrl,
      websiteUrl: display.websiteUrl,
      talks: group.map((session) => ({
        sessionId: session.id,
        title: session.title,
        year: session.event.startDate.getFullYear(),
        eventName: session.event.name,
        eventSlug: session.event.slug,
        sessionType: session.sessionType,
      })),
      totalAppearances: group.length,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Fetch every published speaker session across all events whose schedule
 * is public (null scheduleStatus treated as published for legacy rows).
 */
/**
 * Hard cap for directory materialization; paginate by event beyond this limit.
 */
const SPEAKER_DIRECTORY_SESSION_CAP = 2_000;

export async function fetchAllPublishedSpeakerSessions(): Promise<
  DirectorySessionInput[]
> {
  // Select only required fields, respect the schedule publish gate, and exclude out-of-window talks
  // so directory cards cannot deep-link to sessions omitted from public schedule and session lists.
  const rows = await prisma.session.findMany({
    where: {
      isPublished: true,
      speakerName: { not: null },
      sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
      event: {
        AND: [publicEventListingWhere(), { OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }] }],
      },
    },
    select: {
      id: true,
      eventId: true,
      title: true,
      speakerName: true,
      speakerPhoto: true,
      speakerClerkUserId: true,
      sessionType: true,
      startTime: true,
      endTime: true,
      event: {
        select: { name: true, slug: true, startDate: true, endDate: true },
      },
      cfpSubmission: {
        select: {
          eventId: true,
          sessionId: true,
          clerkUserId: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          photoUrl: true,
          linkedinUrl: true,
          xHandle: true,
          youtubeUrl: true,
          websiteUrl: true,
        },
      },
    },
    orderBy: { startTime: "desc" },
    take: SPEAKER_DIRECTORY_SESSION_CAP,
  });

  return rows
    .filter((row) =>
      isSessionWithinEventWindow(
        row.startTime,
        row.endTime,
        row.event.startDate,
        row.event.endDate,
      ),
    )
    .map((row) => ({
      id: row.id,
      title: row.title,
      speakerName: row.speakerName,
      speakerPhoto: row.speakerPhoto,
      speakerClerkUserId: row.speakerClerkUserId,
      sessionType: row.sessionType,
      event: {
        name: row.event.name,
        slug: row.event.slug,
        startDate: row.event.startDate,
      },
      // Public reads have no verified actor who could bind an unclaimed CFP
      // to a linked account. A matching display name alone cannot do that.
      cfpSubmission:
        row.cfpSubmission &&
        (!row.speakerClerkUserId || row.cfpSubmission.clerkUserId === row.speakerClerkUserId) &&
        sessionBoundToTalk(row.cfpSubmission, row)
          ? {
              organization: row.cfpSubmission.organization,
              jobTitle: row.cfpSubmission.jobTitle,
              photoUrl: row.cfpSubmission.photoUrl,
              linkedinUrl: row.cfpSubmission.linkedinUrl,
              xHandle: row.cfpSubmission.xHandle,
              youtubeUrl: row.cfpSubmission.youtubeUrl,
              websiteUrl: row.cfpSubmission.websiteUrl,
            }
          : null,
    }));
}
