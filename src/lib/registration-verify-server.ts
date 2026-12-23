/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@/generated/prisma/client';
import { checkRateLimit } from '@/lib/rate-limit';
import { createLogger, logWarn } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { sendRegistrationConfirmationEmail } from '@/lib/registration-confirmation-email';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { isTwilioConfigured, sendSms } from '@/lib/twilio';
import {
  VERIFY_RESEND_COOLDOWN_MS,
  VERIFY_RESEND_DAILY_CAP,
  buildEmailVerifyUrl,
  escapeVerifyEmailHtml,
  evaluateEmailVerification,
  evaluatePhoneVerification,
  hashVerifySecret,
  issueEmailVerifyToken,
  issuePhoneVerifyCode,
  type VerifyOutcome,
} from '@/lib/registration-verify';

const confirmationLog = createLogger('registration-confirmation');

export function isAutomaticFreeConfirmationEligible(registration: {
  status: string;
  eventId: string;
  tokenEventId: string;
  stripePaymentId: string | null;
  paidAmountCents: number | null;
}): boolean {
  return registration.status === 'CONFIRMED' &&
    registration.eventId === registration.tokenEventId &&
    registration.stripePaymentId === null &&
    (registration.paidAmountCents === null || registration.paidAmountCents === 0);
}

export type DeliveryStatus =
  | 'limited'
  | 'sent'
  | 'skipped_unconfigured'
  | 'failed'
  | 'not_applicable'
  | 'already_verified';

export interface IssueContactVerificationResult {
  email: DeliveryStatus;
  phone: DeliveryStatus;
  emailExpiresAt: Date | null;
  phoneExpiresAt: Date | null;
}

function publicOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      /* fall through */
    }
  }
  return 'http://localhost:3000';
}

/**
 * Issue (or re-issue) hashed email/phone verification secrets and attempt
 * delivery. Never throws on provider failure — registration must complete
 * even when Resend/Twilio are unconfigured or reject the message.
 */
export async function issueAndSendContactVerification(input: {
  registrationId: string;
  /** When email, only re-issue email. When 'phone', only phone. Default both. */
  channels?: 'email' | 'phone' | 'both';
  /** Holder generation authorized by the resend action; omitted for initial issuance. */
  expectedTransferCount?: number;
  now?: Date;
}): Promise<IssueContactVerificationResult> {
  const now = input.now ?? new Date();
  const channels = input.channels ?? 'both';
  const result: IssueContactVerificationResult = {
    email: 'not_applicable',
    phone: 'not_applicable',
    emailExpiresAt: null,
    phoneExpiresAt: null,
  };

  const registration = await prisma.registration.findUnique({
    where: { id: input.registrationId },
    select: {
      id: true,
      email: true,
      phone: true,
      smsConsent: true,
      emailVerifiedAt: true,
      phoneVerifiedAt: true,
      emailVerifyExpiresAt: true,
      phoneVerifyExpiresAt: true,
      transferCount: true,
      event: { select: { slug: true, name: true } },
    },
  });
  if (!registration) return result;
  if (input.expectedTransferCount !== undefined &&
      (registration.transferCount ?? 0) !== input.expectedTransferCount) return result;

  // Reserve cooldown before daily capacity so concurrent losers do not spend it.
  // Both windows belong to the current holder and use the existing limiter store.
  const reserve = async (channel: 'email' | 'phone', hash: string, expiresAt: Date): Promise<'limited' | 'failed' | 'already_verified' | 'not_applicable' | null> => {
    const email = channel === 'email';
    const previous = email ? registration.emailVerifyExpiresAt : registration.phoneVerifyExpiresAt;
    const key = `${registration.id}:${registration.transferCount ?? 0}`;
    const cooldown = await checkRateLimit({
      bucket: `public:verify-cooldown:${channel}`, key, limit: 1,
      windowMs: VERIFY_RESEND_COOLDOWN_MS, now: now.getTime(), failOpenOnBackendError: false,
    });
    if (!cooldown.allowed) return cooldown.backendError ? 'failed' : 'limited';
    const daily = await checkRateLimit({
      bucket: `public:verify-issuance:${channel}`,
      key,
      limit: VERIFY_RESEND_DAILY_CAP,
      windowMs: 24 * 60 * 60 * 1000,
      now: now.getTime(),
      failOpenOnBackendError: false,
    });
    if (!daily.allowed) return daily.backendError ? 'failed' : 'limited';
    const updated = await prisma.registration.updateMany({
      where: {
        id: registration.id,
        transferCount: registration.transferCount,
        ...(email ? { emailVerifiedAt: null, emailVerifyExpiresAt: previous }
          : { phoneVerifiedAt: null, phoneVerifyExpiresAt: previous }),
      },
      data: email ? { emailVerifyTokenHash: hash, emailVerifyExpiresAt: expiresAt }
        : { phoneVerifyCodeHash: hash, phoneVerifyExpiresAt: expiresAt },
    });
    if (updated.count === 1) return null;
    const latest = await prisma.registration.findUnique({
      where: { id: registration.id },
      select: { transferCount: true, emailVerifiedAt: true, phoneVerifiedAt: true },
    });
    if (!latest || latest.transferCount !== registration.transferCount) return 'not_applicable';
    if (email ? latest.emailVerifiedAt : latest.phoneVerifiedAt) return 'already_verified';
    return 'limited';
  };

  const doEmail = channels === 'email' || channels === 'both';
  const doPhone = channels === 'phone' || channels === 'both';

  if (doEmail) {
    if (registration.emailVerifiedAt) {
      result.email = 'already_verified';
    } else {
      const issued = issueEmailVerifyToken(now);
      const blocked = await reserve('email', issued.tokenHash, issued.expiresAt);
      if (blocked) {
        result.email = blocked;
      } else {
        result.emailExpiresAt = issued.expiresAt;

        if (!isResendConfigured()) {
          result.email = 'skipped_unconfigured';
        } else {
          const link = buildEmailVerifyUrl(
            publicOrigin(),
            registration.event.slug,
            issued.token
          );
          const eventName = escapeVerifyEmailHtml(registration.event.name);
          const delivery = await sendEmail({
            to: registration.email,
            subject: `Verify your email for ${registration.event.name}`,
            html: `<p>Thanks for registering for <strong>${eventName}</strong>.</p><p><a href="${link}">Confirm your email address</a></p><p>This single-use link expires ${escapeVerifyEmailHtml(issued.expiresAt.toUTCString())}. If you did not register, you can ignore this message.</p>`,
            text: `Thanks for registering for ${registration.event.name}. Confirm your email: ${link}\nThis single-use link expires ${issued.expiresAt.toUTCString()}.`,
            idempotencyKey: `email-verify:${registration.id}:${issued.tokenHash.slice(0, 16)}`,
          });
          if (delivery.success) result.email = 'sent';
          else if (delivery.skipped) result.email = 'skipped_unconfigured';
          else result.email = 'failed';
        }
      }
    }
  }

  if (doPhone) {
    const consentedPhone =
      registration.phone && registration.smsConsent === true
        ? registration.phone
        : null;
    if (!consentedPhone) {
      result.phone = 'not_applicable';
    } else if (registration.phoneVerifiedAt) {
      result.phone = 'already_verified';
    } else {
      const issued = issuePhoneVerifyCode(now);
      const blocked = await reserve('phone', issued.codeHash, issued.expiresAt);
      if (blocked) {
        result.phone = blocked;
      } else {
        result.phoneExpiresAt = issued.expiresAt;

        if (!isTwilioConfigured()) {
          result.phone = 'skipped_unconfigured';
        } else {
          const delivery = await sendSms({
            to: consentedPhone,
            body: `Your ${registration.event.name} verification code is ${issued.code}. It expires in 15 minutes. If you did not register, ignore this message.`,
          });
          if (delivery.success) result.phone = 'sent';
          else if (delivery.skipped) result.phone = 'skipped_unconfigured';
          else result.phone = 'failed';
        }
      }
    }
  }

  if (!input.channels && [result.email, result.phone].some(status => status === 'limited' || status === 'failed')) {
    logWarn('Initial contact verification unavailable', {
      scope: 'registration-verify', email: result.email, phone: result.phone,
    });
  }
  return result;
}

export async function applyEmailVerification(input: {
  token: string;
  eventSlug: string;
  now?: Date;
}): Promise<{ outcome: VerifyOutcome; registrationId?: string; transferCount?: number | null }> {
  const now = input.now ?? new Date();
  const tokenHash = hashVerifySecret(input.token);
  const registration = await prisma.registration.findFirst({
    where: {
      emailVerifyTokenHash: tokenHash,
      event: { slug: input.eventSlug },
    },
    select: {
      id: true,
      emailVerifyTokenHash: true,
      transferCount: true,
      emailVerifyExpiresAt: true,
      emailVerifiedAt: true,
      event: { select: { id: true } },
    },
  });

  if (!registration) {
    // Already verified + token cleared, or never issued — try soft "reused/invalid"
    // by scanning already-verified without token is not possible; treat as invalid.
    return { outcome: 'invalid' };
  }

  const outcome = evaluateEmailVerification({
    storedHash: registration.emailVerifyTokenHash,
    expiresAt: registration.emailVerifyExpiresAt,
    verifiedAt: registration.emailVerifiedAt,
    providedToken: input.token,
    now,
  });

  if (outcome !== 'ok') {
    return { outcome, registrationId: registration.id, transferCount: registration.transferCount };
  }

  // Single-use: set verifiedAt and clear token in one conditional update
  const updated = await prisma.registration.updateMany({
    where: {
      id: registration.id,
      emailVerifyTokenHash: tokenHash,
      emailVerifiedAt: null,
      emailVerifyExpiresAt: { gt: now },
    },
    data: {
      emailVerifiedAt: now,
      emailVerifyTokenHash: null,
      emailVerifyExpiresAt: null,
    },
  });

  if (updated.count !== 1) {
    // Race: another request won, or expired between check and update
    const latest = await prisma.registration.findUnique({
      where: { id: registration.id },
      select: { emailVerifiedAt: true },
    });
    return {
      outcome: latest?.emailVerifiedAt ? 'already_verified' : 'expired',
      registrationId: registration.id,
      transferCount: registration.transferCount,
    };
  }

  // Verification is committed. Email and audit failures must not undo it or block navigation.
  try {
    const confirmed = await prisma.registration.findUnique({
      where: { id: registration.id },
      select: {
        id: true, email: true, firstName: true, lastName: true, status: true, eventId: true,
        transferCount: true, emailVerifiedAt: true,
        stripePaymentId: true, paidAmountCents: true,
        event: { select: { id: true, slug: true, name: true, startDate: true, timezone: true } },
        ticketType: { select: { name: true } },
      },
    });
    const tokenEventId = registration.event.id;
    if (confirmed && confirmed.emailVerifiedAt &&
        confirmed.transferCount === registration.transferCount && confirmed.event.id === tokenEventId &&
        isAutomaticFreeConfirmationEligible({ ...confirmed, tokenEventId })) {
      let sent = false;
      try {
        const delivery = await sendRegistrationConfirmationEmail({
          to: confirmed.email,
          firstName: confirmed.firstName,
          lastName: confirmed.lastName,
          eventName: confirmed.event.name,
          eventStartDate: confirmed.event.startDate,
          eventTimezone: confirmed.event.timezone,
          eventSlug: confirmed.event.slug,
          registrationId: confirmed.id,
          transferCount: confirmed.transferCount,
          ticketName: confirmed.ticketType.name,
        });
        sent = delivery.sent === true;
        if (!delivery.sent) {
          confirmationLog.warn('Automatic registration confirmation unavailable', {
            registrationId: registration.id,
            code: delivery.reason === 'resend_unconfigured' ? 'resend_unconfigured' : 'delivery_failed',
          });
        }
      } catch {
        confirmationLog.warn('Automatic registration confirmation unavailable', {
          registrationId: registration.id, code: 'sender_threw',
        });
      }
      try {
        await prisma.auditLog.create({
          data: {
            actorType: 'SYSTEM', actorId: 'registration-confirmation:auto',
            action: 'registration.confirmation_auto_send', entityType: 'Registration',
            entityId: registration.id,
            diff: { eventId: tokenEventId, sent } as Prisma.InputJsonValue,
          },
        });
      } catch {
        confirmationLog.warn('Automatic registration confirmation unavailable', {
          registrationId: registration.id, code: 'audit_write_failed',
        });
      }
    }
  } catch {
    confirmationLog.warn('Automatic registration confirmation unavailable', {
      registrationId: registration.id, code: 'registration_read_failed',
    });
  }

  return { outcome: 'ok', registrationId: registration.id, transferCount: registration.transferCount };
}

export async function applyPhoneVerification(input: {
  registrationId: string;
  eventSlug: string;
  code: string;
  now?: Date;
}): Promise<{ outcome: VerifyOutcome }> {
  const now = input.now ?? new Date();
  const registration = await prisma.registration.findFirst({
    where: {
      id: input.registrationId,
      event: { slug: input.eventSlug },
    },
    select: {
      id: true,
      phoneVerifyCodeHash: true,
      phoneVerifyExpiresAt: true,
      phoneVerifiedAt: true,
      phone: true,
      smsConsent: true,
    },
  });

  if (!registration || !registration.phone || registration.smsConsent !== true) {
    return { outcome: 'invalid' };
  }

  const outcome = evaluatePhoneVerification({
    storedHash: registration.phoneVerifyCodeHash,
    expiresAt: registration.phoneVerifyExpiresAt,
    verifiedAt: registration.phoneVerifiedAt,
    providedCode: input.code,
    now,
  });

  if (outcome !== 'ok') return { outcome };

  const codeHash = hashVerifySecret(input.code.trim());
  const updated = await prisma.registration.updateMany({
    where: {
      id: registration.id,
      phoneVerifyCodeHash: codeHash,
      phoneVerifiedAt: null,
      phoneVerifyExpiresAt: { gt: now },
    },
    data: {
      phoneVerifiedAt: now,
      phoneVerifyCodeHash: null,
      phoneVerifyExpiresAt: null,
    },
  });

  if (updated.count !== 1) {
    const latest = await prisma.registration.findUnique({
      where: { id: registration.id },
      select: { phoneVerifiedAt: true },
    });
    return {
      outcome: latest?.phoneVerifiedAt ? 'already_verified' : 'expired',
    };
  }

  return { outcome: 'ok' };
}
