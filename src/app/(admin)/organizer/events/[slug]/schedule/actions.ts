'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { requireEventPermission, eventPermissionRefFromInput, UNPARSED_EVENT_REF } from '@/lib/event-permission';
import { createTrackRecord, updateTrackRecord } from "@/lib/track-write-service";
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import type { Prisma, SessionType } from '@prisma/client';
import { z } from 'zod';
import {
  assertSessionRoomPlacement,
  moveScheduledSession,
  scheduleAcceptedTalk,
  ScheduleMutationError,
  validateSessionRelations,
} from '@/lib/schedule-service';
import {
  buildEventScopedTrackWhere,
  roomBelongsToEventVenue,
  trackDeletionBlocker,
} from '@/lib/track-management';
import { normalizeSessionRecordingUrl } from '@/lib/session-recording';
import { liveCheckHttpUrlOnSave } from '@/lib/link-check/probe';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { normalizeSpeakerBlurb } from '@/lib/speaker-blurb';
import {
  linkSessionSpeakerByEmail,
  lockSessionForSpeakerLinkSql,
  unlinkSessionSpeaker,
  writeSessionWithSpeakerLinkGuard,
} from '@/lib/speaker-account-link';
import {
  normalizeCoSpeakers,
  ORGANIZER_SESSION_SPEAKER_SELECT,
  SESSION_PRIMARY_BEFORE_SELECT,
  syncSessionSpeakerRows,
  type CoSpeakerInput,
} from '@/lib/session-speakers';

/** Speaker rows returned with a saved session so the schedule can refresh them. */
const SESSION_SPEAKERS_INCLUDE = {
  select: ORGANIZER_SESSION_SPEAKER_SELECT,
  orderBy: [{ displayOrder: 'asc' as const }, { id: 'asc' as const }],
};

const log = createLogger("slug-schedule-actions");

/**
 * Normalize outbound URLs before an optional live HEAD check. Reject definite 404 or 410 responses
 * while allowing network timeouts to soft-pass.
 */
async function normalizeAndLiveCheckUrl(
  value: unknown,
  label: string
): Promise<string | null> {
  const normalized = normalizeOptionalHttpUrl(value, { label });
  if (!normalized) return null;
  const live = await liveCheckHttpUrlOnSave(normalized, { label });
  if (!live.ok) {
    throw new Error(live.error);
  }
  return live.url;
}

const schedulePlacementSchema = z.object({
  roomId: z.string().min(1).max(200),
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
});

const moveScheduleSchema = z.object({
  eventId: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200),
  expected: schedulePlacementSchema.extend({ roomId: z.string().max(200).nullable() }),
  target: schedulePlacementSchema.extend({ roomId: z.string().max(200).nullable() }),
});

const acceptedTalkScheduleSchema = z.object({
  eventId: z.string().min(1).max(200),
  submissionId: z.string().min(1).max(200),
  roomId: z.string().min(1).max(200),
  startTime: z.coerce.date(),
});

const scheduleStatusSchema = z.enum(['DRAFT', 'PUBLISHED']);
const scheduleIdentifierSchema = z.string().min(1).max(200);

function revalidateScheduleSurfaces(eventSlug: string) {
  revalidatePath(`/organizer/events/${eventSlug}/schedule`);
  revalidatePath(`/events/${eventSlug}/schedule`);
  revalidatePath(`/events/${eventSlug}/sessions`);
  revalidatePath(`/events/${eventSlug}/recap`);
  // Featured-talk widgets live on track pages; keep them in the public invalidate set.
  revalidatePath(`/events/${eventSlug}/tracks`);
  revalidatePath(`/api/v1/events/${eventSlug}`);
}

function scheduleActionError(error: unknown) {
  if (error instanceof ScheduleMutationError) {
    return { ok: false as const, code: error.code, error: error.message };
  }
  log.error('Schedule mutation failed', error);
  return {
    ok: false as const,
    code: 'UNKNOWN' as const,
    error: 'The schedule could not be updated. Try again.',
  };
}

export async function setScheduleVisibility(eventId: string, input: unknown) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = z.string().min(1).max(200).safeParse(eventId);
  const parsedStatus = scheduleStatusSchema.safeParse(input);
  if (!parsedEventId.success || !parsedStatus.success) {
    return { ok: false as const, error: 'Choose a valid schedule status.' };
  }

  const event = await prisma.event.findUnique({
    where: { id: parsedEventId.data },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { ok: false as const, error: 'Event not found.' };
  }

  const publishedAt = parsedStatus.data === 'PUBLISHED' ? new Date() : null;
  const updated = await prisma.event.update({
    where: { id: event.id },
    data: {
      scheduleStatus: parsedStatus.data,
      schedulePublishedAt: publishedAt,
    },
    select: { scheduleStatus: true, schedulePublishedAt: true },
  });
  revalidateScheduleSurfaces(event.slug);

  return {
    ok: true as const,
    status: updated.scheduleStatus ?? parsedStatus.data,
    publishedAt: updated.schedulePublishedAt?.toISOString() ?? null,
  };
}

export async function moveSessionOnSchedule(input: unknown) {
  const actorId = await requireEventPermission('event:manage', eventPermissionRefFromInput(input, 'session', ['eventId', 'sessionId']));
  const parsed = moveScheduleSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      code: 'INVALID_PLACEMENT' as const,
      error: 'Choose a valid room and time slot.',
    };
  }

  try {
    const result = await moveScheduledSession(parsed.data, actorId);
    const event = await prisma.event.findUnique({
      where: { id: parsed.data.eventId },
      select: { slug: true },
    });
    if (event) revalidateScheduleSurfaces(event.slug);
    return { ok: true as const, ...result };
  } catch (error) {
    return scheduleActionError(error);
  }
}

export async function scheduleAcceptedTalkOnSchedule(input: unknown) {
  const actorId = await requireEventPermission('event:manage', eventPermissionRefFromInput(input, 'submission', ['eventId', 'submissionId']));
  const parsed = acceptedTalkScheduleSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      code: 'INVALID_PLACEMENT' as const,
      error: 'Choose a valid room and time slot.',
    };
  }

  try {
    const result = await scheduleAcceptedTalk(parsed.data, actorId);
    const event = await prisma.event.findUnique({
      where: { id: parsed.data.eventId },
      select: { slug: true },
    });
    if (event) revalidateScheduleSurfaces(event.slug);
    return { ok: true as const, ...result };
  } catch (error) {
    return scheduleActionError(error);
  }
}

// Validate speaker-account linking inputs before locked session updates.

// Carry the speaker identity and, for unlinking, the account the organizer reviewed. Compare them
// under the Session lock so decisions about a replaced speaker write nothing.
const expectedSpeakerNameSchema = z.string().max(500);
const speakerAccountLinkSchema = z.object({
  sessionId: scheduleIdentifierSchema,
  email: z.string().max(320),
  expectedSpeakerName: expectedSpeakerNameSchema,
});
const speakerAccountUnlinkSchema = z.object({
  sessionId: scheduleIdentifierSchema,
  expectedSpeakerName: expectedSpeakerNameSchema,
  expectedClerkUserId: scheduleIdentifierSchema,
});

function revalidateSpeakerSurfaces(eventSlug: string) {
  revalidateScheduleSurfaces(eventSlug);
  revalidatePath(`/events/${eventSlug}/speakers`, 'layout');
  revalidatePath('/speakers');
  revalidatePath('/');
}

/** Link a session's speaker to the signed-in account behind an exact email. */
export async function linkSessionSpeakerAccount(input: unknown) {
  await requireEventPermission('event:manage', eventPermissionRefFromInput(input, 'session', ['sessionId']));
  const parsed = speakerAccountLinkSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Enter the email the speaker signs in with.' };
  }
  try {
    const result = await linkSessionSpeakerByEmail(
      parsed.data.sessionId,
      parsed.data.email,
      parsed.data.expectedSpeakerName
    );
    if (result.ok) revalidateSpeakerSurfaces(result.eventSlug);
    return result;
  } catch (error) {
    log.error('Speaker account link failed', error instanceof Error ? error.name : 'unknown');
    return { ok: false as const, error: 'The speaker could not be linked. Try again.' };
  }
}

/** Remove a session speaker's account link; imported details show again. */
export async function unlinkSessionSpeakerAccount(input: unknown) {
  await requireEventPermission('event:manage', eventPermissionRefFromInput(input, 'session', ['sessionId']));
  const parsed = speakerAccountUnlinkSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Choose a valid session.' };
  }
  try {
    const result = await unlinkSessionSpeaker(parsed.data.sessionId, {
      speakerName: parsed.data.expectedSpeakerName,
      clerkUserId: parsed.data.expectedClerkUserId,
    });
    if (result.ok) revalidateSpeakerSurfaces(result.eventSlug);
    return result;
  } catch (error) {
    log.error('Speaker account unlink failed', error instanceof Error ? error.name : 'unknown');
    return { ok: false as const, error: 'The speaker could not be unlinked. Try again.' };
  }
}

// ─── SESSION ACTIONS ───────────────────────────────

export async function createSession(
  eventId: string,
  data: {
    title: string;
    description?: string | null;
    speakerName?: string | null;
    speakerTitle?: string | null;
    speakerCompany?: string | null;
    speakerBio?: string | null;
    speakerBlurb?: string | null;
    speakerPhoto?: string | null;
    speakerXHandle?: string | null;
    speakerLinkedin?: string | null;
    startTime: string | Date;
    endTime: string | Date;
    capacityOverride?: number | null;
    /** Inherit the event signup default with null; true or false explicitly overrides it. */
    signupsEnabled?: boolean | null;
    sessionType: SessionType;
    trackId?: string | null;
    roomId?: string | null;
    slidesUrl?: string | null;
    slidesBaseUrl?: string | null;
    recordingUrl?: string | null;
    isPublished?: boolean;
    isFeatured?: boolean;
    featuredOrder?: number | null;
    tags?: string[];
    /** Panelists or co-presenters after the primary speaker, in order. */
    coSpeakers?: CoSpeakerInput[];
  }
) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = scheduleIdentifierSchema.parse(eventId);
  const coSpeakers = normalizeCoSpeakers(data.coSpeakers);
  const speakerBlurb = normalizeSpeakerBlurb(data.speakerBlurb);
  const speakerPhoto = normalizeOptionalHttpUrl(data.speakerPhoto, {
    label: 'Speaker photo URL',
    kind: 'image',
  });
  const speakerLinkedin = normalizeOptionalHttpUrl(data.speakerLinkedin, {
    label: 'Speaker LinkedIn URL',
  });
  const slidesUrl = await normalizeAndLiveCheckUrl(data.slidesUrl, 'Slides URL');
  const recordingNormalized = normalizeSessionRecordingUrl(data.recordingUrl);
  let recordingUrl = recordingNormalized;
  if (recordingNormalized) {
    const live = await liveCheckHttpUrlOnSave(recordingNormalized, {
      label: 'Recording URL',
    });
    if (!live.ok) throw new Error(live.error);
    recordingUrl = live.url;
  }
  await validateSessionRelations(parsedEventId, {
    trackId: data.trackId,
    roomId: data.roomId,
  });

  const startTime = new Date(data.startTime);
  const endTime = new Date(data.endTime);
  try {
    await assertSessionRoomPlacement({
      eventId: parsedEventId,
      candidateId: `new:${parsedEventId}:${startTime.toISOString()}`,
      roomId: data.roomId ?? null,
      startTime,
      endTime,
      speakerName: data.speakerName ?? null,
      sessionType: data.sessionType,
      capacityOverride: data.capacityOverride ?? null,
      title: data.title,
    });
  } catch (error) {
    if (error instanceof ScheduleMutationError) {
      throw new Error(error.message);
    }
    throw error;
  }

  const sessionData = {
    eventId: parsedEventId,
    title: data.title,
    description: data.description ?? null,
    speakerName: data.speakerName ?? null,
    speakerTitle: data.speakerTitle ?? null,
    speakerCompany: data.speakerCompany ?? null,
    speakerBio: data.speakerBio ?? null,
    speakerBlurb,
    speakerPhoto,
    speakerXHandle: data.speakerXHandle ?? null,
    speakerLinkedin,
    startTime,
    endTime,
    capacityOverride: data.capacityOverride ?? null,
    signupsEnabled: data.signupsEnabled ?? null,
    sessionType: data.sessionType,
    trackId: data.trackId ?? null,
    roomId: data.roomId ?? null,
    slidesUrl,
    slidesBaseUrl: data.slidesBaseUrl ?? null,
    recordingUrl,
    isPublished: data.isPublished ?? false,
    isFeatured: data.isFeatured ?? false,
    featuredOrder: data.featuredOrder ?? null,
    tags: data.tags ?? [],
  } satisfies Prisma.SessionUncheckedCreateInput;

  // A panel's lineup is written with the session so it never exists half-built.
  const session =
    coSpeakers.length === 0
      ? await prisma.session.create({
          data: sessionData,
          include: { track: true, room: true },
        })
      : await prisma.$transaction(async (tx) => {
          const created = await tx.session.create({
            data: sessionData,
            select: { id: true },
          });
          await syncSessionSpeakerRows(tx, created.id, coSpeakers, null);
          return tx.session.findUniqueOrThrow({
            where: { id: created.id },
            include: { track: true, room: true, speakers: SESSION_SPEAKERS_INCLUDE },
          });
        });

  const event = await prisma.event.findUnique({
    where: { id: parsedEventId },
    select: { slug: true },
  });

  if (event) {
    revalidateScheduleSurfaces(event.slug);
  }

  return session;
}

export async function updateSession(
  eventId: string,
  sessionId: string,
  data: Partial<{
    title: string;
    description: string | null;
    speakerName: string | null;
    speakerTitle: string | null;
    speakerCompany: string | null;
    speakerBio: string | null;
    speakerBlurb: string | null;
    speakerPhoto: string | null;
    speakerXHandle: string | null;
    speakerLinkedin: string | null;
    startTime: string | Date;
    endTime: string | Date;
    capacityOverride: number | null;
    /** Inherit the event signup default with null; true or false explicitly overrides it. */
    signupsEnabled: boolean | null;
    sessionType: SessionType;
    trackId: string | null;
    roomId: string | null;
    slidesUrl: string | null;
    slidesBaseUrl: string | null;
    recordingUrl: string | null;
    isPublished: boolean;
    isFeatured: boolean;
    featuredOrder: number | null;
    tags: string[];
    /**
     * Panelists or co-presenters after the primary speaker, in order. Omit to
     * leave the lineup alone; an empty list removes every co-speaker.
     */
    coSpeakers: CoSpeakerInput[];
  }>
) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = scheduleIdentifierSchema.parse(eventId);
  const parsedSessionId = scheduleIdentifierSchema.parse(sessionId);
  const coSpeakers =
    data.coSpeakers === undefined ? undefined : normalizeCoSpeakers(data.coSpeakers);
  const updateData: Prisma.SessionUncheckedUpdateManyInput = {};

  if (data.title !== undefined) updateData.title = data.title;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.speakerName !== undefined) updateData.speakerName = data.speakerName;
  if (data.speakerTitle !== undefined) updateData.speakerTitle = data.speakerTitle;
  if (data.speakerCompany !== undefined) updateData.speakerCompany = data.speakerCompany;
  if (data.speakerBio !== undefined) updateData.speakerBio = data.speakerBio;
  if (data.speakerBlurb !== undefined) {
    updateData.speakerBlurb = normalizeSpeakerBlurb(data.speakerBlurb);
  }
  if (data.speakerPhoto !== undefined) {
    updateData.speakerPhoto = normalizeOptionalHttpUrl(data.speakerPhoto, {
      label: 'Speaker photo URL',
      kind: 'image',
    });
  }
  if (data.speakerXHandle !== undefined) updateData.speakerXHandle = data.speakerXHandle;
  if (data.speakerLinkedin !== undefined) {
    updateData.speakerLinkedin = normalizeOptionalHttpUrl(data.speakerLinkedin, {
      label: 'Speaker LinkedIn URL',
    });
  }
  if (data.startTime !== undefined) updateData.startTime = new Date(data.startTime);
  if (data.endTime !== undefined) updateData.endTime = new Date(data.endTime);
  if (data.capacityOverride !== undefined) updateData.capacityOverride = data.capacityOverride;
  if (data.signupsEnabled !== undefined) updateData.signupsEnabled = data.signupsEnabled;
  if (data.sessionType !== undefined) updateData.sessionType = data.sessionType;
  if (data.trackId !== undefined) updateData.trackId = data.trackId;
  if (data.roomId !== undefined) updateData.roomId = data.roomId;
  if (data.slidesUrl !== undefined) {
    updateData.slidesUrl = await normalizeAndLiveCheckUrl(
      data.slidesUrl,
      'Slides URL'
    );
  }
  if (data.slidesBaseUrl !== undefined) updateData.slidesBaseUrl = data.slidesBaseUrl;
  if (data.recordingUrl !== undefined) {
    const recordingNormalized = normalizeSessionRecordingUrl(data.recordingUrl);
    if (!recordingNormalized) {
      updateData.recordingUrl = null;
    } else {
      const live = await liveCheckHttpUrlOnSave(recordingNormalized, {
        label: 'Recording URL',
      });
      if (!live.ok) throw new Error(live.error);
      updateData.recordingUrl = live.url;
    }
  }
  if (data.isPublished !== undefined) updateData.isPublished = data.isPublished;
  if (data.isFeatured !== undefined) updateData.isFeatured = data.isFeatured;
  if (data.featuredOrder !== undefined) updateData.featuredOrder = data.featuredOrder;
  if (data.tags !== undefined) updateData.tags = data.tags;

  await validateSessionRelations(parsedEventId, {
    trackId: data.trackId,
    roomId: data.roomId,
  });

  const existing = await prisma.session.findFirst({
    where: { id: parsedSessionId, eventId: parsedEventId },
    select: {
      id: true,
      title: true,
      roomId: true,
      startTime: true,
      endTime: true,
      speakerName: true,
      sessionType: true,
      capacityOverride: true,
    },
  });
  if (!existing) {
    throw new Error('Session not found for this event.');
  }

  const nextRoomId =
    data.roomId !== undefined ? data.roomId : existing.roomId;
  const nextStart =
    data.startTime !== undefined
      ? new Date(data.startTime)
      : existing.startTime;
  const nextEnd =
    data.endTime !== undefined ? new Date(data.endTime) : existing.endTime;
  const nextSpeaker =
    data.speakerName !== undefined ? data.speakerName : existing.speakerName;
  const nextType =
    data.sessionType !== undefined ? data.sessionType : existing.sessionType;
  const nextCapacity =
    data.capacityOverride !== undefined
      ? data.capacityOverride
      : existing.capacityOverride;
  const nextTitle = data.title !== undefined ? data.title : existing.title;

  try {
    await assertSessionRoomPlacement({
      eventId: parsedEventId,
      candidateId: parsedSessionId,
      roomId: nextRoomId,
      startTime: nextStart,
      endTime: nextEnd,
      speakerName: nextSpeaker,
      sessionType: nextType,
      capacityOverride: nextCapacity,
      title: nextTitle,
    });
  } catch (error) {
    if (error instanceof ScheduleMutationError) {
      throw new Error(error.message);
    }
    throw error;
  }

  const writeSession = async (
    tx: Prisma.TransactionClient,
    clearLink: { speakerClerkUserId?: null }
  ) => {
    // Read under the lock, before the write: the planner finds the primary's
    // row by the name it had, so a rename updates that row in place, and tells
    // a field the organizer cleared from one that was already blank.
    const before = coSpeakers !== undefined || data.speakerName !== undefined
      ? await tx.session.findFirst({
          where: { id: parsedSessionId, eventId: parsedEventId },
          select: SESSION_PRIMARY_BEFORE_SELECT,
        })
      : null;
    const updated = await tx.session.updateMany({
      where: { id: parsedSessionId, eventId: parsedEventId },
      data: { ...updateData, ...clearLink },
    });
    if (updated.count !== 1) {
      throw new Error('Session not found for this event.');
    }
    if (coSpeakers !== undefined || data.speakerName !== undefined) {
      await syncSessionSpeakerRows(tx, parsedSessionId, coSpeakers, before);
    }
  };

  // Clear the account link atomically when replacing the speaker, retaining it for casing or spacing
  // edits. Lock the Session for lineup changes even without a name write so they serialize with
  // account linking.
  if (coSpeakers && data.speakerName === undefined) {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw(lockSessionForSpeakerLinkSql(parsedSessionId));
      await writeSession(tx, {});
    });
  } else {
    await writeSessionWithSpeakerLinkGuard(
      parsedSessionId,
      data.speakerName,
      writeSession
    );
  }

  const session = await prisma.session.findFirstOrThrow({
    where: { id: parsedSessionId, eventId: parsedEventId },
    include: {
      track: true,
      room: true,
      ...(coSpeakers ? { speakers: SESSION_SPEAKERS_INCLUDE } : {}),
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: parsedEventId },
    select: { slug: true },
  });

  if (event) {
    revalidateScheduleSurfaces(event.slug);
  }

  return session;
}

export async function deleteSession(sessionId: string) {
  await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { eventId: true },
  });

  const deleted = await prisma.session.delete({
    where: { id: sessionId },
  });

  if (session) {
    const event = await prisma.event.findUnique({
      where: { id: session.eventId },
      select: { slug: true },
    });

    if (event) {
      revalidatePath(`/organizer/events/${event.slug}/schedule`);
    }
  }

  return deleted;
}

export async function togglePublishSession(sessionId: string) {
  await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

  const current = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { isPublished: true, eventId: true },
  });

  if (!current) {
    throw new Error('Session not found');
  }

  const updated = await prisma.session.update({
    where: { id: sessionId },
    data: { isPublished: !current.isPublished },
    include: {
      track: true,
      room: true,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: current.eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/schedule`);
  }

  return updated;
}

export async function toggleFeaturedSession(sessionId: string) {
  await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

  const current = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      eventId: true,
      trackId: true,
      isFeatured: true,
      featuredOrder: true,
    },
  });

  if (!current) {
    throw new Error('Session not found');
  }

  const nextFeatured = !current.isFeatured;
  const nextOrder = nextFeatured
    ? (
        await prisma.session.aggregate({
          where: {
            eventId: current.eventId,
            trackId: current.trackId,
            isFeatured: true,
          },
          _max: { featuredOrder: true },
        })
      )._max.featuredOrder ?? -1
    : null;

  const updated = await prisma.session.update({
    where: { id: sessionId },
    data: {
      isFeatured: nextFeatured,
      featuredOrder: nextOrder === null ? null : nextOrder + 1,
    },
    include: { track: true, room: true },
  });

  const event = await prisma.event.findUnique({
    where: { id: current.eventId },
    select: { slug: true },
  });
  if (event) revalidateScheduleSurfaces(event.slug);

  return updated;
}

export async function moveFeaturedSession(
  sessionId: string,
  direction: 'up' | 'down'
) {
  await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

  const current = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      eventId: true,
      trackId: true,
      isFeatured: true,
      featuredOrder: true,
    },
  });
  if (!current) throw new Error('Session not found');
  if (!current.isFeatured) throw new Error('Only featured sessions can be reordered');

  const peers = await prisma.session.findMany({
    where: {
      eventId: current.eventId,
      trackId: current.trackId,
      isFeatured: true,
    },
    select: { id: true, featuredOrder: true, startTime: true },
    orderBy: [{ featuredOrder: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
  });
  const index = peers.findIndex((peer) => peer.id === sessionId);
  const swapIndex = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || !peers[swapIndex]) return current;

  const currentOrder = current.featuredOrder ?? index;
  const swapOrder = peers[swapIndex].featuredOrder ?? swapIndex;
  await prisma.$transaction([
    prisma.session.update({
      where: { id: current.id },
      data: { featuredOrder: swapOrder },
    }),
    prisma.session.update({
      where: { id: peers[swapIndex].id },
      data: { featuredOrder: currentOrder },
    }),
  ]);

  const event = await prisma.event.findUnique({
    where: { id: current.eventId },
    select: { slug: true },
  });
  if (event) revalidateScheduleSurfaces(event.slug);

  return { ...current, isFeatured: true, featuredOrder: swapOrder };
}

export async function bulkPublishSessions(sessionIds: string[]) {
  await requireEventPermission('event:manage', { resource: 'session', id: sessionIds.find((id) => typeof id === 'string' && id.length > 0) ?? UNPARSED_EVENT_REF });

  if (sessionIds.length === 0) {
    return [];
  }

  const firstSession = await prisma.session.findUnique({
    where: { id: sessionIds[0] },
    select: { eventId: true },
  });

  await prisma.session.updateMany({
    where: { id: { in: sessionIds } },
    data: { isPublished: true },
  });

  const sessions = await prisma.session.findMany({
    where: { id: { in: sessionIds } },
    include: {
      track: true,
      room: true,
    },
  });

  if (firstSession) {
    const event = await prisma.event.findUnique({
      where: { id: firstSession.eventId },
      select: { slug: true },
    });

    if (event) {
      revalidatePath(`/organizer/events/${event.slug}/schedule`);
    }
  }

  return sessions;
}

// ─── TRACK ACTIONS ────────────────────────────────

async function getTrackEvent(eventId: string, roomId?: string | null) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, venueId: true },
  });

  if (!event) {
    throw new Error('Event not found');
  }

  if (roomId) {
    const room = await prisma.room.findUnique({
      where: { id: roomId },
      select: { venueId: true },
    });

    if (!room || !roomBelongsToEventVenue(event.venueId, room.venueId)) {
      throw new Error('The selected room does not belong to this event venue.');
    }
  }

  return event;
}

const TRACK_RELATIONS_INCLUDE = {
  room: true,
  sessions: {
    include: {
      room: true,
      track: true,
    },
  },
} as const;

export async function createTrack(
  eventId: string,
  data: {
    name: string;
    description?: string | null;
    color?: string | null;
    roomId?: string | null;
  }
) {
  await requireEventPermission('event:manage', { eventId });
  const event = await getTrackEvent(eventId, data.roomId);

  const { business: { row } } = await createTrackRecord(eventId, {
    name: data.name, description: data.description || null,
    color: data.color || null, roomId: data.roomId || null,
  });
  const track = await prisma.track.findFirstOrThrow({
    where: buildEventScopedTrackWhere(eventId, row.id),
    include: TRACK_RELATIONS_INCLUDE,
  });

  revalidatePath(`/organizer/events/${event.slug}/schedule`);

  return track;
}

export async function updateTrack(
  eventId: string,
  trackId: string,
  data: Partial<{
    name: string;
    description: string | null;
    color: string | null;
    roomId: string | null;
  }>
) {
  await requireEventPermission('event:manage', { eventId });
  const event = await getTrackEvent(eventId, data.roomId);

  const result = await updateTrackRecord(trackId, data, {
    notFound: "Track not found for this event.",
    authorize(row) {
      if (row.eventId !== eventId) throw new Error('Track not found for this event.');
    },
  });

  const track = await prisma.track.findFirstOrThrow({
    where: buildEventScopedTrackWhere(eventId, trackId),
    include: TRACK_RELATIONS_INCLUDE,
  });

  if (result.changed) {
    revalidatePath(`/organizer/events/${event.slug}/schedule`);
    if (result.renamed) {
      revalidatePath('/');
      revalidatePath(`/events/${event.slug}`, 'layout');
    }
  }

  return track;
}

export async function deleteTrack(eventId: string, trackId: string) {
  await requireEventPermission('event:manage', { eventId });
  const event = await getTrackEvent(eventId);

  const track = await prisma.track.findFirst({
    where: buildEventScopedTrackWhere(eventId, trackId),
    select: {
      id: true,
      _count: { select: { sessions: true } },
    },
  });

  if (!track) {
    throw new Error('Track not found for this event.');
  }

  const deletionBlocker = trackDeletionBlocker(track._count.sessions);
  if (deletionBlocker) {
    throw new Error(deletionBlocker);
  }

  const deleted = await prisma.track.deleteMany({
    where: buildEventScopedTrackWhere(eventId, trackId),
  });

  if (deleted.count !== 1) {
    throw new Error('Track could not be deleted. Refresh and try again.');
  }

  revalidatePath(`/organizer/events/${event.slug}/schedule`);
  return { id: track.id };
}

// ─── WORKSHOP MATERIALS ───────────────────────────

const workshopMaterialKindSchema = z.enum([
  'handout',
  'prereq',
  'slides',
  'dataset',
  'link',
]);

const workshopMaterialInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional().nullable(),
  url: z.string().trim().max(2048).optional().nullable(),
  kind: workshopMaterialKindSchema.optional().nullable(),
  isGated: z.boolean().optional(),
  displayOrder: z.number().int().min(0).max(10_000).optional(),
});

async function loadWorkshopSessionForEvent(eventId: string, sessionId: string) {
  const session = await prisma.session.findFirst({
    where: { id: sessionId, eventId },
    select: {
      id: true,
      sessionType: true,
      event: { select: { slug: true } },
    },
  });
  if (!session) {
    throw new Error('Session not found for this event.');
  }
  if (session.sessionType !== 'WORKSHOP') {
    throw new Error('Workshop materials can only be attached to WORKSHOP sessions.');
  }
  return session;
}

function serializeWorkshopMaterial<T extends {
  id: string;
  sessionId: string;
  title: string;
  description: string | null;
  url: string | null;
  kind: string | null;
  isGated: boolean;
  displayOrder: number;
  createdAt: Date;
  updatedAt: Date;
}>(material: T) {
  return {
    id: material.id,
    sessionId: material.sessionId,
    title: material.title,
    description: material.description,
    url: material.url,
    kind: material.kind,
    isGated: material.isGated,
    displayOrder: material.displayOrder,
    createdAt: material.createdAt.toISOString(),
    updatedAt: material.updatedAt.toISOString(),
  };
}

export async function listWorkshopMaterials(eventId: string, sessionId: string) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = scheduleIdentifierSchema.parse(eventId);
  const parsedSessionId = scheduleIdentifierSchema.parse(sessionId);
  await loadWorkshopSessionForEvent(parsedEventId, parsedSessionId);

  const materials = await prisma.workshopMaterial.findMany({
    where: { sessionId: parsedSessionId },
    orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
  });
  return materials.map(serializeWorkshopMaterial);
}

export async function createWorkshopMaterial(
  eventId: string,
  sessionId: string,
  input: unknown
) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = scheduleIdentifierSchema.parse(eventId);
  const parsedSessionId = scheduleIdentifierSchema.parse(sessionId);
  const parsed = workshopMaterialInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Check material title, URL, and order fields.' };
  }

  const session = await loadWorkshopSessionForEvent(parsedEventId, parsedSessionId);

  let url: string | null = null;
  try {
    url = normalizeOptionalHttpUrl(parsed.data.url ?? null, {
      label: 'Material URL',
    });
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : 'Invalid material URL.',
    };
  }

  const maxOrder = await prisma.workshopMaterial.aggregate({
    where: { sessionId: parsedSessionId },
    _max: { displayOrder: true },
  });
  const displayOrder =
    parsed.data.displayOrder ?? (maxOrder._max.displayOrder ?? -1) + 1;

  const material = await prisma.workshopMaterial.create({
    data: {
      sessionId: parsedSessionId,
      title: parsed.data.title,
      description: parsed.data.description?.trim() ? parsed.data.description.trim() : null,
      url,
      kind: parsed.data.kind ?? null,
      isGated: parsed.data.isGated ?? true,
      displayOrder,
    },
  });

  revalidateScheduleSurfaces(session.event.slug);
  revalidatePath(`/events/${session.event.slug}/schedule/${parsedSessionId}`);

  return { ok: true as const, material: serializeWorkshopMaterial(material) };
}

export async function updateWorkshopMaterial(
  eventId: string,
  sessionId: string,
  materialId: string,
  input: unknown
) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = scheduleIdentifierSchema.parse(eventId);
  const parsedSessionId = scheduleIdentifierSchema.parse(sessionId);
  const parsedMaterialId = scheduleIdentifierSchema.parse(materialId);
  const parsed = workshopMaterialInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Check material title, URL, and order fields.' };
  }

  const session = await loadWorkshopSessionForEvent(parsedEventId, parsedSessionId);

  const existing = await prisma.workshopMaterial.findFirst({
    where: { id: parsedMaterialId, sessionId: parsedSessionId },
    select: { id: true },
  });
  if (!existing) {
    return { ok: false as const, error: 'Material not found for this session.' };
  }

  let url: string | null = null;
  try {
    url = normalizeOptionalHttpUrl(parsed.data.url ?? null, {
      label: 'Material URL',
    });
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : 'Invalid material URL.',
    };
  }

  const material = await prisma.workshopMaterial.update({
    where: { id: parsedMaterialId },
    data: {
      title: parsed.data.title,
      description: parsed.data.description?.trim() ? parsed.data.description.trim() : null,
      url,
      kind: parsed.data.kind ?? null,
      isGated: parsed.data.isGated ?? true,
      ...(parsed.data.displayOrder !== undefined
        ? { displayOrder: parsed.data.displayOrder }
        : {}),
    },
  });

  revalidateScheduleSurfaces(session.event.slug);
  revalidatePath(`/events/${session.event.slug}/schedule/${parsedSessionId}`);

  return { ok: true as const, material: serializeWorkshopMaterial(material) };
}

export async function deleteWorkshopMaterial(
  eventId: string,
  sessionId: string,
  materialId: string
) {
  await requireEventPermission('event:manage', { eventId });
  const parsedEventId = scheduleIdentifierSchema.parse(eventId);
  const parsedSessionId = scheduleIdentifierSchema.parse(sessionId);
  const parsedMaterialId = scheduleIdentifierSchema.parse(materialId);

  const session = await loadWorkshopSessionForEvent(parsedEventId, parsedSessionId);

  const deleted = await prisma.workshopMaterial.deleteMany({
    where: { id: parsedMaterialId, sessionId: parsedSessionId },
  });
  if (deleted.count !== 1) {
    return { ok: false as const, error: 'Material not found for this session.' };
  }

  revalidateScheduleSurfaces(session.event.slug);
  revalidatePath(`/events/${session.event.slug}/schedule/${parsedSessionId}`);

  return { ok: true as const };
}
