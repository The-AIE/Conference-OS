/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma, SessionType } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  buildScheduleChangeEvents,
  durationForTalkFormat,
  evaluateSchedulePlacement,
  sessionTypeForTalkFormat,
  type SchedulePlacement,
} from '@/lib/schedule-editor';
import {
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';
import {
  buildEventScopedTrackWhere,
  roomBelongsToEventVenue,
} from '@/lib/track-management';

export type ScheduleMutationCode =
  | 'CONFLICT'
  | 'INVALID_PLACEMENT'
  | 'NOT_FOUND';

export class ScheduleMutationError extends Error {
  constructor(
    readonly code: ScheduleMutationCode,
    message: string
  ) {
    super(message);
    this.name = 'ScheduleMutationError';
  }
}

export interface MoveScheduleInput {
  eventId: string;
  sessionId: string;
  expected: SchedulePlacement;
  target: SchedulePlacement;
}

export interface ScheduleAcceptedTalkInput {
  eventId: string;
  submissionId: string;
  roomId: string;
  startTime: Date;
}

const scheduledSessionInclude = {
  track: true,
  room: true,
} satisfies Prisma.SessionInclude;

async function runSerializable<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: 'Serializable',
      });
    } catch (error) {
      const isWriteConflict =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2034';
      if (isWriteConflict && attempt === 0) continue;
      if (isWriteConflict) {
        throw new ScheduleMutationError(
          'CONFLICT',
          'The schedule changed while this edit was saving. Refresh and try again.'
        );
      }
      throw error;
    }
  }
  throw new ScheduleMutationError('CONFLICT', 'The schedule could not be locked.');
}

async function placementContext(
  tx: Prisma.TransactionClient,
  eventId: string,
  candidateId: string,
  roomId: string
) {
  const [room, sessions] = await Promise.all([
    tx.room.findFirst({
      where: {
        id: roomId,
        isActive: true,
        venue: { events: { some: { id: eventId } } },
      },
      select: {
        id: true,
        name: true,
        capacity: true,
        roomType: true,
      },
    }),
    tx.session.findMany({
      where: { eventId, id: { not: candidateId } },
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
    }),
  ]);

  if (!room) {
    throw new ScheduleMutationError(
      'INVALID_PLACEMENT',
      'The selected room is not available for this event.'
    );
  }
  return { room, sessions };
}

/**
 * Track/event ownership and room-venue membership for create/edit session
 * actions. Room *availability* (isActive + venue hosts this event) is
 * enforced separately by assertSessionRoomPlacement.
 */
export async function validateSessionRelations(
  eventId: string,
  relations: { trackId?: string | null; roomId?: string | null }
) {
  if (relations.trackId) {
    const track = await prisma.track.findFirst({
      where: buildEventScopedTrackWhere(eventId, relations.trackId),
      select: { id: true },
    });
    if (!track) {
      throw new Error('The selected track does not belong to this event.');
    }
  }

  if (relations.roomId) {
    const [event, room] = await Promise.all([
      prisma.event.findUnique({
        where: { id: eventId },
        select: { venueId: true },
      }),
      prisma.room.findUnique({
        where: { id: relations.roomId },
        select: { venueId: true },
      }),
    ]);
    if (!event || !room || !roomBelongsToEventVenue(event.venueId, room.venueId)) {
      throw new Error('The selected room does not belong to this event venue.');
    }
  }
}

/**
 * Hard-block room and speaker double-bookings for create/edit session actions
 * (#390 room, #743 speaker). Unassigned sessions (null roomId) still enforce
 * speaker time conflicts; room checks run only when a room is selected.
 * Throws ScheduleMutationError INVALID_PLACEMENT with a clear conflict message.
 */
export async function assertSessionRoomPlacement(input: {
  eventId: string;
  /** Existing session id, or a temporary id for creates. */
  candidateId: string;
  roomId: string | null | undefined;
  startTime: Date;
  endTime: Date;
  speakerName?: string | null;
  sessionType: SessionType;
  capacityOverride?: number | null;
  title?: string | null;
}): Promise<string[]> {
  if (input.endTime.getTime() <= input.startTime.getTime()) {
    throw new ScheduleMutationError(
      'INVALID_PLACEMENT',
      'A session must end after it starts.'
    );
  }

  const roomId = input.roomId ?? null;
  let sessions: Awaited<ReturnType<typeof placementContext>>['sessions'];
  let rooms: Awaited<ReturnType<typeof placementContext>>['room'][] = [];

  if (roomId) {
    const context = await placementContext(
      prisma,
      input.eventId,
      input.candidateId,
      roomId
    );
    sessions = context.sessions;
    rooms = [context.room];
  } else {
    sessions = await prisma.session.findMany({
      where: { eventId: input.eventId, id: { not: input.candidateId } },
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
  }

  const guards = evaluateSchedulePlacement(
    {
      id: input.candidateId,
      title: input.title ?? null,
      roomId,
      startTime: input.startTime,
      endTime: input.endTime,
      speakerName: input.speakerName ?? null,
      sessionType: input.sessionType,
      capacityOverride: input.capacityOverride ?? null,
    },
    {
      roomId,
      startTime: input.startTime,
      endTime: input.endTime,
    },
    sessions,
    rooms
  );
  if (guards.blocked) {
    throw new ScheduleMutationError(
      'INVALID_PLACEMENT',
      guards.errors[0] ?? 'That placement is not available.'
    );
  }
  return guards.warnings;
}

export async function moveScheduledSession(
  input: MoveScheduleInput,
  actorId: string
) {
  return runSerializable(async (tx) => {
    const current = await tx.session.findFirst({
      where: { id: input.sessionId, eventId: input.eventId },
      include: scheduledSessionInclude,
    });
    if (!current) {
      throw new ScheduleMutationError('NOT_FOUND', 'Session not found.');
    }

    if (new Date(input.target.endTime) <= new Date(input.target.startTime)) {
      throw new ScheduleMutationError(
        'INVALID_PLACEMENT',
        'A session must end after it starts.'
      );
    }

    // Room overlaps when assigned; speaker overlaps always (#743).
    const guards = input.target.roomId
      ? await (async () => {
          const { room, sessions } = await placementContext(
            tx,
            input.eventId,
            current.id,
            input.target.roomId as string
          );
          return evaluateSchedulePlacement(
            current,
            { ...input.target, roomId: input.target.roomId as string },
            sessions,
            [room]
          );
        })()
      : await (async () => {
          const sessions = await tx.session.findMany({
            where: { eventId: input.eventId, id: { not: current.id } },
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
          return evaluateSchedulePlacement(
            current,
            {
              roomId: null,
              startTime: input.target.startTime,
              endTime: input.target.endTime,
            },
            sessions,
            []
          );
        })();
    if (guards.blocked) {
      throw new ScheduleMutationError(
        'INVALID_PLACEMENT',
        guards.errors[0] ?? 'That placement is not available.'
      );
    }

    const updatedCount = await tx.session.updateMany({
      where: {
        id: current.id,
        eventId: input.eventId,
        roomId: input.expected.roomId,
        startTime: new Date(input.expected.startTime),
        endTime: new Date(input.expected.endTime),
      },
      data: {
        roomId: input.target.roomId,
        startTime: new Date(input.target.startTime),
        endTime: new Date(input.target.endTime),
      },
    });
    if (updatedCount.count !== 1) {
      throw new ScheduleMutationError(
        'CONFLICT',
        'This session changed in another editor. Refresh before trying again.'
      );
    }

    const before = {
      roomId: current.roomId,
      startTime: current.startTime,
      endTime: current.endTime,
    };
    const eventNames = buildScheduleChangeEvents(before, input.target);
    const changedAt = new Date().toISOString();
    await tx.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'session.schedule_changed',
        entityType: 'Session',
        entityId: current.id,
        diff: {
          before: {
            roomId: current.roomId,
            startTime: current.startTime.toISOString(),
            endTime: current.endTime.toISOString(),
          },
          after: {
            roomId: input.target.roomId,
            startTime: new Date(input.target.startTime).toISOString(),
            endTime: new Date(input.target.endTime).toISOString(),
          },
        },
      },
    });

    if (current.isPublished && eventNames.length > 0) {
      await tx.domainEvent.createMany({
        data: eventNames.map((name) => ({
          eventId: input.eventId,
          name,
          actorType: 'HUMAN' as const,
          actorId,
          payload: {
            sessionId: current.id,
            title: current.title,
            before: {
              roomId: current.roomId,
              startTime: current.startTime.toISOString(),
              endTime: current.endTime.toISOString(),
            },
            after: {
              roomId: input.target.roomId,
              startTime: new Date(input.target.startTime).toISOString(),
              endTime: new Date(input.target.endTime).toISOString(),
            },
            changedAt,
            notificationCategory: 'logistics',
            requiresAttendeeNotification: true,
            requiresReminderReplan: true,
            requiresIcsRefresh: true,
          },
        })),
      });
    }

    const updated = await tx.session.findUniqueOrThrow({
      where: { id: current.id },
      include: scheduledSessionInclude,
    });
    return {
      session: updated,
      warnings: guards.warnings,
      propagationEvents: current.isPublished ? eventNames : [],
    };
  });
}

export async function scheduleAcceptedTalk(
  input: ScheduleAcceptedTalkInput,
  actorId: string
) {
  return runSerializable(async (tx) => {
    const submission = await tx.cfpSubmission.findFirst({
      where: {
        id: input.submissionId,
        eventId: input.eventId,
        status: { in: ['ACCEPTED', 'CONFIRMED'] },
        sessionId: null,
      },
    });
    if (!submission) {
      throw new ScheduleMutationError(
        'CONFLICT',
        'This accepted talk is no longer available in the unscheduled tray.'
      );
    }

    const durationMinutes = durationForTalkFormat(submission.talkFormat);
    const endTime = new Date(input.startTime.getTime() + durationMinutes * 60_000);
    const speakerName = `${submission.firstName} ${submission.lastName}`.trim();
    const sessionType = sessionTypeForTalkFormat(submission.talkFormat);
    const { room, sessions } = await placementContext(
      tx,
      input.eventId,
      `cfp:${submission.id}`,
      input.roomId
    );
    const guards = evaluateSchedulePlacement(
      {
        id: `cfp:${submission.id}`,
        roomId: null,
        startTime: input.startTime,
        endTime,
        speakerName,
        sessionType,
        capacityOverride: null,
      },
      { roomId: input.roomId, startTime: input.startTime, endTime },
      sessions,
      [room]
    );
    if (guards.blocked) {
      throw new ScheduleMutationError(
        'INVALID_PLACEMENT',
        guards.errors[0] ?? 'That placement is not available.'
      );
    }

    const preferredTrack = submission.trackPreference
      ? await tx.track.findFirst({
          where: {
            eventId: input.eventId,
            name: { equals: submission.trackPreference, mode: 'insensitive' },
          },
          select: { id: true },
        })
      : null;
    let speakerPhoto: string | null;
    let speakerLinkedin: string | null;
    try {
      speakerPhoto = normalizeOptionalHttpUrl(submission.photoUrl, {
        label: 'Speaker photo URL',
        kind: 'image',
      });
      speakerLinkedin = normalizeOptionalHttpUrl(submission.linkedinUrl, {
        label: 'Speaker LinkedIn URL',
      });
    } catch (error) {
      if (error instanceof HttpUrlValidationError) {
        throw new ScheduleMutationError('INVALID_PLACEMENT', error.message);
      }
      throw error;
    }

    const created = await tx.session.create({
      data: {
        eventId: input.eventId,
        title: submission.talkTitle,
        description: submission.talkAbstract,
        speakerName,
        speakerTitle: submission.jobTitle,
        speakerCompany: submission.organization,
        speakerBio: submission.bio,
        speakerPhoto,
        speakerXHandle: submission.xHandle,
        speakerLinkedin,
        sessionType: sessionType as SessionType,
        trackId: preferredTrack?.id ?? null,
        roomId: input.roomId,
        startTime: input.startTime,
        endTime,
        isPublished: false,
      },
    });
    const claimed = await tx.cfpSubmission.updateMany({
      where: {
        id: submission.id,
        eventId: input.eventId,
        status: { in: ['ACCEPTED', 'CONFIRMED'] },
        sessionId: null,
      },
      data: { sessionId: created.id },
    });
    if (claimed.count !== 1) {
      throw new ScheduleMutationError(
        'CONFLICT',
        'This accepted talk was scheduled in another editor.'
      );
    }

    await tx.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'session.scheduled_from_cfp',
        entityType: 'Session',
        entityId: created.id,
        diff: {
          cfpSubmissionId: submission.id,
          roomId: input.roomId,
          startTime: input.startTime.toISOString(),
          endTime: endTime.toISOString(),
        },
      },
    });

    const session = await tx.session.findUniqueOrThrow({
      where: { id: created.id },
      include: scheduledSessionInclude,
    });
    return { session, warnings: guards.warnings };
  });
}
