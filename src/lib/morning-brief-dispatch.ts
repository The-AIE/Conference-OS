/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Deliver morning briefs through preference-gated email, optional consent-gated SMS, and optional
 * preference-gated Web Push. Push supplements rather than replaces email or SMS, and unconfigured
 * providers log and skip without throwing.
 */

import {
  canSend,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import {
  assembleMorningBrief,
  type EventBriefContext,
} from '@/lib/morning-brief-data';
import {
  buildMorningBriefEmailBodies,
  buildMorningBriefPushPayload,
  buildMorningBriefSmsBody,
  buildMorningBriefSubject,
  isInQuietHours,
  morningBriefIdempotencyKey,
  type MorningBrief,
  type MorningBriefRecipientData,
} from '@/lib/morning-brief';
import { prisma } from '@/lib/db';
import { appError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import { sendPushToEmail, type PushSubscriptionSendDb } from '@/lib/push-subscriptions';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import {
  isTwilioConfigured,
  normalizePhone,
  sendSms,
} from '@/lib/twilio';

const morningBriefLog = createLogger('morning-brief');

export type MorningBriefSendResult = {
  email: string;
  role: string;
  emailSent: boolean;
  emailReason?: string;
  smsSent: boolean;
  smsReason?: string;
  pushSent: boolean;
  pushReason?: string;
};

/**
 * Assemble + deliver one recipient's morning brief.
 */
export async function sendMorningBriefToRecipient(
  recipient: MorningBriefRecipientData,
  event: EventBriefContext,
  now: Date = new Date()
): Promise<MorningBriefSendResult> {
  const base: MorningBriefSendResult = {
    email: recipient.email,
    role: recipient.role,
    emailSent: false,
    smsSent: false,
    pushSent: false,
  };

  if (isInQuietHours(now, event.timezone || 'UTC')) {
    return {
      ...base,
      emailReason: 'quiet_hours',
      smsReason: 'quiet_hours',
      pushReason: 'quiet_hours',
    };
  }

  const brief = recipient.role === 'sponsor' && recipient.eventId !== event.id ? null : await assembleMorningBrief({
    event,
    email: recipient.email,
    name: recipient.name,
    clerkUserId: recipient.clerkUserId,
    role: recipient.role,
    now,
  });

  if (!brief) {
    return {
      ...base,
      emailReason: 'no_brief',
      smsReason: 'no_brief',
      pushReason: 'no_brief',
    };
  }

  const emailOutcome = await sendMorningBriefEmail(brief, recipient.email);
  const smsOutcome = await sendMorningBriefSms(brief, recipient);
  const pushOutcome = await sendMorningBriefPush(brief, recipient.email, recipient.clerkUserId);

  return {
    email: recipient.email,
    role: brief.role,
    emailSent: emailOutcome.sent,
    emailReason: emailOutcome.reason,
    smsSent: smsOutcome.sent,
    smsReason: smsOutcome.reason,
    pushSent: pushOutcome.sent,
    pushReason: pushOutcome.reason,
  };
}

async function sendMorningBriefEmail(
  brief: MorningBrief,
  toEmail: string
): Promise<{ sent: boolean; reason: string }> {
  const email = toEmail.trim().toLowerCase();
  if (!email) return { sent: false, reason: 'no_email' };

  const allowed = await canSend(
    email,
    'email',
    'event_updates',
    prisma as unknown as CommPreferenceDb
  );
  if (!allowed) {
    morningBriefLog.info('email skipped — CommPreference opt-out', {
      email,
      eventId: brief.eventId,
    });
    return { sent: false, reason: 'opted_out' };
  }

  if (!isResendConfigured()) {
    morningBriefLog.info('Resend not configured; logging only', {
      code: 'ERR_JOB_002',
      email,
      eventId: brief.eventId,
      role: brief.role,
      dayKey: brief.dayKey,
    });
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const baseUrl = resolvePublicAppOrigin();
  const subject = buildMorningBriefSubject(brief);
  const { html, text } = buildMorningBriefEmailBodies(brief, baseUrl);
  const idempotencyKey = morningBriefIdempotencyKey({
    eventId: brief.eventId,
    email,
    dayKey: brief.dayKey,
    role: brief.role,
    channel: 'email',
  });

  const delivery = await sendEmail({
    to: email,
    subject,
    html,
    text,
    idempotencyKey,
  });

  if (!delivery.success) {
    if ('skipped' in delivery && delivery.skipped) {
      return { sent: false, reason: 'resend_unconfigured' };
    }
    const err = appError('ERR_JOB_003', {
      message: delivery.error || 'Morning brief email failed',
      context: { email, channel: 'email', eventId: brief.eventId },
    });
    morningBriefLog.appError(err);
    throw err;
  }

  return { sent: true, reason: 'ok' };
}

async function sendMorningBriefSms(
  brief: MorningBrief,
  recipient: Pick<
    MorningBriefRecipientData,
    'email' | 'phone' | 'smsConsent' | 'clerkUserId'
  >
): Promise<{ sent: boolean; reason: string }> {
  const phone = normalizePhone(recipient.phone);
  if (!phone) return { sent: false, reason: 'no_phone' };

  // TCPA: require registration-time consent when we have the flag;
  // if smsConsent is explicitly false, skip. Null (unknown volunteer/vendor)
  // still requires CommPreference allow — but we require truthy consent for
  // registration-sourced SMS. Volunteers without a consent field: only send
  // if CommPreference sms/event_updates is not opted out AND phone present.
  if (recipient.smsConsent === false) {
    return { sent: false, reason: 'no_sms_consent' };
  }
  // For registration rows, smsConsent must be true. For other roles without
  // the flag, require explicit opted-in... defaults are opted-in, so we only
  // skip when consent is false. Attendee path sets smsConsent from reg.
  if (recipient.smsConsent !== true && (brief.role === 'attendee' || brief.role === 'sponsor')) {
    return { sent: false, reason: 'no_sms_consent' };
  }

  const email = recipient.email.trim().toLowerCase();
  if (!email) return { sent: false, reason: 'no_email' };

  const allowed = await canSend(
    email,
    'sms',
    'event_updates',
    prisma as unknown as CommPreferenceDb
  );
  if (!allowed) {
    morningBriefLog.info('SMS skipped — CommPreference opt-out', {
      email,
      eventId: brief.eventId,
    });
    return { sent: false, reason: 'opted_out' };
  }

  if (!isTwilioConfigured()) {
    morningBriefLog.info('Twilio not configured; SMS skipped', {
      code: 'ERR_JOB_002',
      email,
      eventId: brief.eventId,
    });
    return { sent: false, reason: 'twilio_unconfigured' };
  }

  const baseUrl = resolvePublicAppOrigin();
  if (brief.role === 'sponsor') {
    // A queued number can be a former company phone. Require this exact
    // destination on a current consenting registration for the verified user.
    if (!recipient.clerkUserId) return { sent: false, reason: 'no_sms_consent' };
    const registrations = await prisma.registration.findMany({
      where: {
        eventId: brief.eventId,
        clerkUserId: recipient.clerkUserId,
        status: { in: ['CONFIRMED', 'CHECKED_IN'] },
        smsConsent: true,
      },
      select: { email: true, phone: true },
    });
    if (!registrations.some(row =>
      row.email.trim().toLowerCase() === email && normalizePhone(row.phone) === phone
    )) {
      return { sent: false, reason: 'no_sms_consent' };
    }
  }
  const body = buildMorningBriefSmsBody(brief, baseUrl);
  const result = await sendSms({ to: phone, body });

  if (!result.success) {
    if (result.skipped) {
      return { sent: false, reason: 'twilio_unconfigured' };
    }
    morningBriefLog.error('SMS send failed', undefined, {
      code: result.code ?? 'ERR_JOB_003',
      email,
      error: result.error,
    });
    // Do not throw — SMS is optional; email may have already succeeded.
    return { sent: false, reason: 'sms_failed' };
  }

  return { sent: true, reason: 'ok' };
}

// Keep the relay's preference and delivery logic. Scope both device lookup
// and stale-endpoint cleanup to the verified sponsor account and address.
function sponsorDevices(email: string, clerkUserId: string): PushSubscriptionSendDb {
  return {
    pushSubscription: {
      findMany: ({ take }) => prisma.pushSubscription.findMany({
        where: {
          email, clerkUserId,
          OR: [{ expirationTime: null }, { expirationTime: { gt: BigInt(Date.now()) } }],
        },
        take,
      }),
      deleteMany: ({ where }) => prisma.pushSubscription.deleteMany({
        where: { ...where, email, clerkUserId },
      }),
    },
  };
}

export async function sendMorningBriefPush(
  brief: MorningBrief,
  toEmail: string,
  clerkUserId?: string | null,
): Promise<{ sent: boolean; reason: string }> {
  const email = toEmail.trim().toLowerCase();
  if (!email) return { sent: false, reason: 'no_email' };

  let pushDb = prisma as unknown as PushSubscriptionSendDb;
  if (brief.role === 'sponsor') {
    if (!clerkUserId) return { sent: false, reason: 'no_subscription' };
    pushDb = sponsorDevices(email, clerkUserId);
  }
  const baseUrl = resolvePublicAppOrigin();
  const payload = buildMorningBriefPushPayload(brief, baseUrl);

  // sendPushToEmail enforces the CommPreference push × event_updates
  // opt-out itself and never throws for missing VAPID config/subscriptions
  // — push is optional; email/SMS above are the fallback. A DB/lookup
  // failure here must not make an otherwise-successful brief send look
  // failed, so catch rather than let it propagate to the caller.
  let result: Awaited<ReturnType<typeof sendPushToEmail>>;
  try {
    result = await sendPushToEmail(email, payload, {
      pushDb,
      prefDb: prisma as unknown as CommPreferenceDb,
      category: 'event_updates',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Push send failed';
    morningBriefLog.error('push relay threw', undefined, {
      email,
      eventId: brief.eventId,
      error: message,
    });
    return { sent: false, reason: 'push_failed' };
  }

  if (result.skippedPreference) {
    morningBriefLog.info('push skipped — CommPreference opt-out', {
      email,
      eventId: brief.eventId,
    });
    return { sent: false, reason: 'opted_out' };
  }

  if (result.attempted === 0) {
    return { sent: false, reason: 'no_subscription' };
  }

  return {
    sent: result.sent > 0,
    reason: result.sent > 0 ? 'ok' : 'push_failed',
  };
}
