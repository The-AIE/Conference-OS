/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Side-effectful session-reminder dispatch (#422 / #1047).
 * Pure helpers live in session-reminders.ts.
 *
 * Schedules the Inngest `session-signup/reminder.requested` event. Channel
 * selection is not done here: the Inngest function runs email, SMS, and
 * push legs in parallel at send time (with per-channel consent gates).
 * This module only builds the payload (signup identity + session copy)
 * and never sends SMS/email itself.
 */

import { createLogger } from "@/lib/logger";
import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import { formatAgendaSpeakerLabel } from '@/lib/my-agenda';
import {
  resolveReminderMinutesBefore,
  SESSION_REMINDER_CANCELLED,
  SESSION_REMINDER_REQUESTED,
  shouldScheduleReminder,
  type SessionReminderCancelData,
  type SessionReminderRequestData,
} from '@/lib/session-reminders';

const log = createLogger("lib-session-reminders-dispatch");

/**
 * Fire-and-forget schedule of a session reminder via Inngest.
 * Never throws — logs and returns false on failure so signup path stays green.
 */
async function scheduleSessionReminder(
  data: SessionReminderRequestData
): Promise<boolean> {
  if (
    !shouldScheduleReminder({
      status: 'SIGNED_UP',
      sessionStartTime: data.sessionStartTime,
    })
  ) {
    return false;
  }

  const minutesBefore = resolveReminderMinutesBefore(data.minutesBefore);
  const payload: SessionReminderRequestData = {
    ...data,
    attendeeEmail: data.attendeeEmail.trim().toLowerCase(),
    minutesBefore,
  };

  try {
    await inngest.send({
      name: SESSION_REMINDER_REQUESTED,
      data: payload,
    });
    return true;
  } catch (error) {
    log.error('[session-reminders] schedule failed', JSON.stringify({
              signupId: data.signupId,
              sessionId: data.sessionId,
              error: error instanceof Error ? error.message : 'unknown',
            }));
    return false;
  }
}

/**
 * Load a signup + session + event and schedule a reminder when status is
 * SIGNED_UP and the session is still in the future. Used after public
 * reserve, waitlist promotion, and organizer confirm.
 */
export async function scheduleReminderForSignupId(
  signupId: string
): Promise<boolean> {
  const id = signupId?.trim();
  if (!id) return false;

  try {
    const row = await prisma.sessionSignup.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        email: true,
        name: true,
        session: {
          select: {
            id: true,
            title: true,
            startTime: true,
            endTime: true,
            speakerName: true,
            room: { select: { name: true } },
            speakers: {
              select: { name: true, displayOrder: true },
              orderBy: { displayOrder: 'asc' },
            },
            event: {
              select: {
                id: true,
                slug: true,
                name: true,
                timezone: true,
              },
            },
          },
        },
      },
    });

    if (!row) return false;
    if (
      !shouldScheduleReminder({
        status: row.status,
        sessionStartTime: row.session.startTime,
      })
    ) {
      return false;
    }

    const speakerLabel = formatAgendaSpeakerLabel({
      speakerName: row.session.speakerName,
      speakers: row.session.speakers,
    });

    return scheduleSessionReminder({
      signupId: row.id,
      sessionId: row.session.id,
      eventId: row.session.event.id,
      eventSlug: row.session.event.slug,
      eventName: row.session.event.name,
      sessionStartTime: row.session.startTime.toISOString(),
      sessionEndTime: row.session.endTime.toISOString(),
      sessionTitle: row.session.title,
      roomName: row.session.room?.name ?? null,
      speakerLabel,
      attendeeEmail: row.email,
      attendeeName: row.name,
      timezone: row.session.event.timezone,
    });
  } catch (error) {
    log.error('[session-reminders] scheduleReminderForSignupId failed', JSON.stringify({
              signupId: id,
              error: error instanceof Error ? error.message : 'unknown',
            }));
    return false;
  }
}

/**
 * Cancel a pending reminder for a signup. Safe to call even if no job exists.
 */
export async function cancelSessionReminder(
  signupId: string
): Promise<boolean> {
  const id = signupId?.trim();
  if (!id) return false;
  try {
    await inngest.send({
      name: SESSION_REMINDER_CANCELLED,
      data: { signupId: id } satisfies SessionReminderCancelData,
    });
    return true;
  } catch (error) {
    log.error('[session-reminders] cancel failed', JSON.stringify({
              signupId: id,
              error: error instanceof Error ? error.message : 'unknown',
            }));
    return false;
  }
}
