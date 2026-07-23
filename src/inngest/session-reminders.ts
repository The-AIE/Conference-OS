/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest function: session agenda reminder email (#422).
 *
 * Triggered by `session-signup/reminder.requested`. Sleeps until
 * sessionStart − minutesBefore, re-checks the signup is still SIGNED_UP,
 * respects CommPreference email/event_updates opt-out, then sends via Resend.
 * Cancelled by `session-signup/reminder.cancelled` matching data.signupId.
 */

import { inngest } from '@/inngest/client';
import {
  canSend,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import {
  buildReminderEmailBodies,
  buildReminderEmailSubject,
  computeReminderAt,
  resolveReminderMinutesBefore,
  SESSION_REMINDER_CANCELLED,
  SESSION_REMINDER_REQUESTED,
  type SessionReminderRequestData,
} from '@/lib/session-reminders';

export const sessionSignupReminder = inngest.createFunction(
  {
    id: 'session-signup-reminder',
    triggers: { event: SESSION_REMINDER_REQUESTED },
    cancelOn: [
      {
        event: SESSION_REMINDER_CANCELLED,
        match: 'data.signupId',
      },
    ],
    // One in-flight reminder per signup (re-sends of the same event are no-ops).
    idempotency: 'event.data.signupId',
    retries: 3,
  },
  async ({ event, step }) => {
    const data = event.data as SessionReminderRequestData;
    const minutesBefore = resolveReminderMinutesBefore(data.minutesBefore);
    const reminderAt = computeReminderAt(data.sessionStartTime, minutesBefore);

    if (!reminderAt) {
      console.warn(
        '[session-reminders] invalid sessionStartTime; skipping',
        JSON.stringify({ signupId: data.signupId })
      );
      return { skipped: true as const, reason: 'invalid_start' };
    }

    // Sleep until the reminder window. If already past, Inngest resolves immediately.
    await step.sleepUntil('wait-until-reminder', reminderAt);

    const outcome = await step.run('send-reminder-email', async () => {
      const signup = await prisma.sessionSignup.findUnique({
        where: { id: data.signupId },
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
                  name: true,
                  slug: true,
                  timezone: true,
                },
              },
            },
          },
        },
      });

      if (!signup || signup.status !== 'SIGNED_UP') {
        return {
          sent: false as const,
          reason: 'signup_not_active' as const,
        };
      }

      const email = (signup.email || data.attendeeEmail || '')
        .trim()
        .toLowerCase();
      if (!email) {
        return { sent: false as const, reason: 'no_email' as const };
      }

      const allowed = await canSend(
        email,
        'email',
        'event_updates',
        prisma as unknown as CommPreferenceDb
      );
      if (!allowed) {
        console.info(
          '[session-reminders] skipped — CommPreference opt-out',
          JSON.stringify({ signupId: signup.id, email })
        );
        return { sent: false as const, reason: 'opted_out' as const };
      }

      if (!isResendConfigured()) {
        console.info(
          '[session-reminders] Resend not configured; logging only',
          JSON.stringify({
            signupId: signup.id,
            sessionId: signup.session.id,
            email,
            sessionTitle: signup.session.title,
          })
        );
        return { sent: false as const, reason: 'resend_unconfigured' as const };
      }

      const speakerFromMulti = signup.session.speakers
        .map((s) => s.name.trim())
        .filter(Boolean)
        .join(', ');
      const speakerLabel =
        speakerFromMulti ||
        signup.session.speakerName?.trim() ||
        data.speakerLabel ||
        null;

      const subject = buildReminderEmailSubject({
        sessionTitle: signup.session.title,
        eventName: signup.session.event.name,
        minutesBefore,
      });
      const { html, text } = buildReminderEmailBodies({
        attendeeName: signup.name || data.attendeeName,
        sessionTitle: signup.session.title,
        eventName: signup.session.event.name,
        eventSlug: signup.session.event.slug,
        sessionStartTime: signup.session.startTime.toISOString(),
        sessionEndTime: signup.session.endTime.toISOString(),
        roomName: signup.session.room?.name ?? data.roomName ?? null,
        speakerLabel,
        minutesBefore,
        timezone: signup.session.event.timezone ?? data.timezone ?? null,
      });

      const delivery = await sendEmail({
        to: email,
        subject,
        html,
        text,
        idempotencyKey: `session-reminder-${signup.id}`,
      });

      if (!delivery.success) {
        if ('skipped' in delivery && delivery.skipped) {
          console.info(
            '[session-reminders] send skipped',
            JSON.stringify({ signupId: signup.id, error: delivery.error })
          );
          return {
            sent: false as const,
            reason: 'resend_unconfigured' as const,
          };
        }
        console.error(
          '[session-reminders] send failed',
          JSON.stringify({ signupId: signup.id, error: delivery.error })
        );
        // Throw so Inngest retries transient provider failures.
        throw new Error(delivery.error || 'Reminder email failed');
      }

      return { sent: true as const, reason: 'ok' as const };
    });

    return outcome;
  }
);
