/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest function: session agenda reminder email + SMS + web push
 * (#422 / #74 B33 / #1047).
 *
 * Triggered by `session-signup/reminder.requested`. Sleeps until
 * sessionStart − minutesBefore, re-checks the signup is still SIGNED_UP,
 * then runs three independent parallel legs at the same offset:
 *   - email (Resend + CommPreference email × event_updates) — primary;
 *     throws on provider failure so Inngest retries that step only
 *   - SMS (Twilio + Registration.smsConsent + CommPreference sms ×
 *     event_updates) — parallel channel, never throws
 *   - push (web push + CommPreference push × event_updates) — parallel
 *     bonus channel, never throws
 *
 * Semantic (#1047): SMS is a *parallel* channel, not a sequential fallback
 * when email fails. All three legs fire at the same reminder offset; a
 * failure in any one leg cannot suppress the other two. SMS is optional
 * (bonus) relative to email: missing consent, phone, Twilio config, or a
 * Twilio error only skip/log the SMS leg. Session signup never implies SMS
 * consent — that requires Registration.smsConsent === true (TCPA).
 *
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
  buildReminderSmsBody,
  computeReminderAt,
  resolveReminderMinutesBefore,
  SESSION_REMINDER_CANCELLED,
  SESSION_REMINDER_REQUESTED,
  type SessionReminderRequestData,
} from '@/lib/session-reminders';
import {
  isTwilioConfigured,
  normalizePhone,
  sendSms,
} from '@/lib/twilio';

/** Fields shared by the email / SMS / push send steps' signup lookup. */
const SIGNUP_SELECT = {
  id: true,
  status: true,
  email: true,
  name: true,
  registrationId: true,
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

export type ReminderSmsLegResult =
  | { sent: true; reason: 'ok' }
  | {
      sent: false;
      reason:
        | 'signup_not_active'
        | 'no_email'
        | 'no_phone'
        | 'no_sms_consent'
        | 'opted_out'
        | 'twilio_unconfigured'
        | 'sms_failed';
    };

export type ReminderPushLegResult = {
  attempted: number;
  sent: number;
  reason: 'signup_not_active' | 'no_email' | 'opted_out' | 'no_subscription' | 'ok' | 'push_failed';
};

/**
 * Email leg of the session reminder. Throws (deliberately) on a real
 * Resend/provider failure so Inngest retries — the caller decides whether
 * that's allowed to affect the SMS/push legs (it should not; see the
 * exported `sessionSignupReminder` function, which runs all legs in parallel).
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
 * SMS leg of the session reminder (#1047).
 *
 * Semantic: *parallel channel*, not a sequential fallback when email fails.
 * Runs at the same offset as the email/push legs; never throws out of this
 * function so a Twilio/DB blip cannot suppress email or push, and a healthy
 * email send is never turned into a retriable function failure by SMS.
 *
 * Consent (TCPA — matches attendee-messages / morning-brief / registration-
 * verify): Registration.smsConsent must be === true AND CommPreference
 * sms × event_updates must allow. Session signup alone never implies SMS
 * consent. Phone comes from Registration (via signup.registrationId, or
 * email+eventId fallback). Sends through the shared `sendSms` helper in
 * `@/lib/twilio` — same pipeline as peer messages and morning briefs.
 */
export async function sendReminderSmsLeg(
  data: SessionReminderRequestData,
  minutesBefore: number
): Promise<ReminderSmsLegResult> {
  // Parallel bonus channel: every step (including this leg's own signup
  // re-fetch) is inside the try so a DB/lookup/Twilio failure never
  // propagates to the parallel email/push legs.
  try {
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

    const registration = await loadRegistrationSmsContact({
      registrationId: signup.registrationId,
      eventId: signup.session.event.id,
      email,
    });

    // TCPA: explicit registration-time SMS consent only. Null/false → no send.
    if (!registration || registration.smsConsent !== true) {
      console.info(
        '[session-reminders] SMS skipped — no Registration.smsConsent',
        JSON.stringify({
          signupId: signup.id,
          email,
          hasRegistration: Boolean(registration),
        })
      );
      return { sent: false, reason: 'no_sms_consent' };
    }

    const phone = normalizePhone(registration.phone);
    if (!phone) {
      return { sent: false, reason: 'no_phone' };
    }

    const allowed = await canSend(
      email,
      'sms',
      'event_updates',
      prisma as unknown as CommPreferenceDb
    );
    if (!allowed) {
      console.info(
        '[session-reminders] SMS skipped — CommPreference opt-out',
        JSON.stringify({ signupId: signup.id, email })
      );
      return { sent: false, reason: 'opted_out' };
    }

    if (!isTwilioConfigured()) {
      console.info(
        '[session-reminders] Twilio not configured; SMS skipped',
        JSON.stringify({
          signupId: signup.id,
          sessionId: signup.session.id,
          email,
        })
      );
      return { sent: false, reason: 'twilio_unconfigured' };
    }

    const body = buildReminderSmsBody({
      sessionTitle: signup.session.title,
      eventName: signup.session.event.name,
      eventSlug: signup.session.event.slug,
      minutesBefore,
      roomName: signup.session.room?.name ?? data.roomName ?? null,
    });

    const delivery = await sendSms({ to: phone, body });

    if (!delivery.success) {
      if (delivery.skipped) {
        console.info(
          '[session-reminders] SMS send skipped',
          JSON.stringify({ signupId: signup.id, error: delivery.error })
        );
        return { sent: false, reason: 'twilio_unconfigured' };
      }
      console.error(
        '[session-reminders] SMS send failed',
        JSON.stringify({ signupId: signup.id, error: delivery.error })
      );
      // Do not throw — SMS is a parallel bonus channel (#1047).
      return { sent: false, reason: 'sms_failed' };
    }

    return { sent: true, reason: 'ok' };
  } catch (error) {
    console.error(
      '[session-reminders] SMS leg threw',
      JSON.stringify({
        signupId: data.signupId,
        error: error instanceof Error ? error.message : 'unknown',
      })
    );
    return { sent: false, reason: 'sms_failed' };
  }
}

/**
 * Resolve phone + smsConsent for a session signup from Registration.
 * Prefers signup.registrationId; falls back to eventId + email when the
 * signup has no linked registration (guest reserve paths).
 */
async function loadRegistrationSmsContact(args: {
  registrationId: string | null;
  eventId: string;
  email: string;
}): Promise<{ phone: string | null; smsConsent: boolean | null } | null> {
  const select = { phone: true, smsConsent: true } as const;
  if (args.registrationId) {
    const byId = await prisma.registration.findUnique({
      where: { id: args.registrationId },
      select,
    });
    if (byId) return byId;
  }
  return prisma.registration.findFirst({
    where: {
      eventId: args.eventId,
      email: args.email,
    },
    select,
  });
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
    const { email, sms, push } = await runReminderLegs(
      step as unknown as StepRunner,
      data,
      minutesBefore
    );
    return { email, sms, push };
  }
);

/** Minimal shape of Inngest's `step` this file depends on — narrow enough
 * to fake in a unit test without a real Inngest test harness. */
export type StepRunner = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

/**
 * Run the email + SMS + push legs as parallel Inngest steps (see Inngest's
 * step-parallelism guide) rather than sequential awaits: if the email leg
 * throws to trigger a provider retry, the SMS and push legs — scheduled in
 * the same batch via `Promise.all` — are still memoized, so a retry only
 * re-runs the step that actually failed. SMS and push must never be
 * silently skipped just because email had a transient failure that
 * iteration.
 *
 * Extracted from the Inngest function body specifically so a unit test can
 * exercise the real `step.run` call sites (not just the leg functions in
 * isolation) with a fake `StepRunner`.
 */
export async function runReminderLegs(
  step: StepRunner,
  data: SessionReminderRequestData,
  minutesBefore: number
): Promise<{
  email: ReminderEmailLegResult;
  sms: ReminderSmsLegResult;
  push: ReminderPushLegResult;
}> {
  const [email, sms, push] = await Promise.all([
    step.run('send-reminder-email', () => sendReminderEmailLeg(data, minutesBefore)),
    step.run('send-reminder-sms', () => sendReminderSmsLeg(data, minutesBefore)),
    step.run('send-reminder-push', () => sendReminderPushLeg(data, minutesBefore)),
  ]);
  return { email, sms, push };
}
