/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest function: session agenda reminder email + web push (#422 / #74 B33).
 *
 * Triggered by `session-signup/reminder.requested`. Sleeps until
 * sessionStart − minutesBefore, re-checks the signup is still SIGNED_UP,
 * respects CommPreference email/event_updates opt-out, then sends via Resend.
 * A separate push step does the same for the `push` channel — independent
 * of the email outcome, since push is a bonus channel (B8), never a
 * replacement for the email/SMS fallback.
 * Cancelled by `session-signup/reminder.cancelled` matching data.signupId.
 */

import { inngest } from '@/inngest/client';
import {
  canSend,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import type { PushSubscriptionDb } from '@/lib/push-subscriptions';
import { sendPushToEmail } from '@/lib/push-subscriptions';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import {
  buildReminderEmailBodies,
  buildReminderEmailSubject,
  buildReminderPushPayload,
  computeReminderAt,
  resolveReminderMinutesBefore,
  SESSION_REMINDER_CANCELLED,
  SESSION_REMINDER_REQUESTED,
  type SessionReminderRequestData,
} from '@/lib/session-reminders';

/** Fields shared by the email and push send steps' signup lookup. */
const SIGNUP_SELECT = {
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
        orderBy: { displayOrder: 'asc' as const },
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
} as const;

export type ReminderEmailLegResult =
  | { sent: true; reason: 'ok' }
  | {
      sent: false;
      reason: 'signup_not_active' | 'no_email' | 'opted_out' | 'resend_unconfigured';
    };

export type ReminderPushLegResult = {
  attempted: number;
  sent: number;
  reason: 'signup_not_active' | 'no_email' | 'opted_out' | 'no_subscription' | 'ok' | 'push_failed';
};

/**
 * Email leg of the session reminder. Throws (deliberately) on a real
 * Resend/provider failure so Inngest retries — the caller decides whether
 * that's allowed to affect the push leg (it should not; see the exported
 * `sessionSignupReminder` function, which runs both legs in parallel).
 */
export async function sendReminderEmailLeg(
  data: SessionReminderRequestData,
  minutesBefore: number
): Promise<ReminderEmailLegResult> {
  const signup = await prisma.sessionSignup.findUnique({
    where: { id: data.signupId },
    select: SIGNUP_SELECT,
  });

  if (!signup || signup.status !== 'SIGNED_UP') {
    return { sent: false, reason: 'signup_not_active' };
  }

  const email = (signup.email || data.attendeeEmail || '').trim().toLowerCase();
  if (!email) {
    return { sent: false, reason: 'no_email' };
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
    return { sent: false, reason: 'opted_out' };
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
    return { sent: false, reason: 'resend_unconfigured' };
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
      return { sent: false, reason: 'resend_unconfigured' };
    }
    console.error(
      '[session-reminders] send failed',
      JSON.stringify({ signupId: signup.id, error: delivery.error })
    );
    // Throw so Inngest retries transient provider failures.
    throw new Error(delivery.error || 'Reminder email failed');
  }

  return { sent: true, reason: 'ok' };
}

/**
 * Push leg of the session reminder. Never throws — a bonus channel must
 * never turn a healthy email send into a retriable function failure, and
 * (per the parallel-step contract this is run under) must never be
 * silently skipped just because the email leg happened to fail.
 */
export async function sendReminderPushLeg(
  data: SessionReminderRequestData,
  minutesBefore: number
): Promise<ReminderPushLegResult> {
  // Push is a bonus channel that must NEVER throw out of this function —
  // every step, including this leg's OWN signup re-fetch (a separate DB
  // round-trip from the email leg's, since these run as independent
  // parallel Inngest steps), is inside the try. A DB/lookup failure here
  // must not turn a healthy email send into a retriable function failure.
  try {
    const signup = await prisma.sessionSignup.findUnique({
      where: { id: data.signupId },
      select: SIGNUP_SELECT,
    });

    if (!signup || signup.status !== 'SIGNED_UP') {
      return { attempted: 0, sent: 0, reason: 'signup_not_active' };
    }

    const email = (signup.email || data.attendeeEmail || '').trim().toLowerCase();
    if (!email) {
      return { attempted: 0, sent: 0, reason: 'no_email' };
    }

    const payload = buildReminderPushPayload({
      sessionTitle: signup.session.title,
      eventName: signup.session.event.name,
      eventSlug: signup.session.event.slug,
      minutesBefore,
      roomName: signup.session.room?.name ?? data.roomName ?? null,
      signupId: signup.id,
    });

    // sendPushToEmail enforces the CommPreference push × event_updates
    // opt-out itself and never throws for missing VAPID config/
    // subscriptions — the outer try/catch here covers everything else.
    const result = await sendPushToEmail(email, payload, {
      pushDb: prisma as unknown as PushSubscriptionDb,
      prefDb: prisma as unknown as CommPreferenceDb,
      category: 'event_updates',
    });

    if (result.skippedPreference) {
      console.info(
        '[session-reminders] push skipped — CommPreference opt-out',
        JSON.stringify({ signupId: signup.id, email })
      );
      return { attempted: 0, sent: 0, reason: 'opted_out' };
    }

    return {
      attempted: result.attempted,
      sent: result.sent,
      reason:
        result.attempted === 0
          ? 'no_subscription'
          : result.sent > 0
            ? 'ok'
            : 'push_failed',
    };
  } catch (error) {
    console.error(
      '[session-reminders] push relay threw',
      JSON.stringify({
        signupId: data.signupId,
        error: error instanceof Error ? error.message : 'unknown',
      })
    );
    return { attempted: 0, sent: 0, reason: 'push_failed' };
  }
}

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

    // Inngest's real `step.run` return type is `Jsonify<Awaited<T>>`, not
    // `T` — a structurally-safe narrowing given every leg result here is
    // already a plain, JSON-serializable object; only the type-level
    // wrapping differs.
    const { email, push } = await runReminderLegs(
      step as unknown as StepRunner,
      data,
      minutesBefore
    );
    return { email, push };
  }
);

/** Minimal shape of Inngest's `step` this file depends on — narrow enough
 * to fake in a unit test without a real Inngest test harness. */
export type StepRunner = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

/**
 * Run the email + push legs as parallel Inngest steps (see Inngest's
 * step-parallelism guide) rather than sequential awaits: if the email leg
 * throws to trigger a provider retry, the push leg — scheduled in the same
 * batch via `Promise.all` — is still memoized, so a retry only re-runs the
 * step that actually failed. Push must never be silently skipped just
 * because email had a transient failure that iteration.
 *
 * Extracted from the Inngest function body specifically so a unit test can
 * exercise the real `step.run` call sites (not just the two leg functions
 * in isolation) with a fake `StepRunner`.
 */
export async function runReminderLegs(
  step: StepRunner,
  data: SessionReminderRequestData,
  minutesBefore: number
): Promise<{ email: ReminderEmailLegResult; push: ReminderPushLegResult }> {
  const [email, push] = await Promise.all([
    step.run('send-reminder-email', () => sendReminderEmailLeg(data, minutesBefore)),
    step.run('send-reminder-push', () => sendReminderPushLeg(data, minutesBefore)),
  ]);
  return { email, push };
}
