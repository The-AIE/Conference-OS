'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from '@/lib/db';
import { cookies } from 'next/headers';
import { getCurrentUser } from '@/lib/auth';
import { assertNotBot } from '@/lib/bot-protection';
import {
  buildConfirmationUrl,
  confirmationCapabilityCookieName,
  verifyConfirmationToken,
  type ConfirmationTokenPayload,
} from '@/lib/confirmation-token';
import {
  canAccessRegistrationAsOwner,
  verifyOutcomeMessage,
  type VerifyOutcome,
} from '@/lib/registration-verify';
import {
  applyEmailVerification,
  applyPhoneVerification,
  issueAndSendContactVerification,
  type DeliveryStatus,
} from '@/lib/registration-verify-server';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';

function validId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

/**
 * Event.slug has no format or length constraint at the schema/API level
 * (the public `/api/v1/events` create route only checks truthy, and the
 * Prisma column is an unrestricted `String`) — unlike `validId()`'s
 * `[A-Za-z0-9_-]{1,100}` shape, which fits `registrationId` (a cuid) but
 * is narrower than real-world slugs can be. `2048` here is not a business
 * rule, just a generic URL-length sanity ceiling to reject pathological
 * input on this rate-limited, bot-gated public endpoint — the DB query
 * itself is a safe parameterized lookup regardless of length. Used only
 * where an eventSlug alone (no owned-registration lookup) needs this
 * basic non-empty / not-pathologically-long check.
 */
function validEventSlug(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
}

async function readAnonymousOwnerProof(
  eventSlug: string,
  registrationId: string,
  confirmationToken?: string | null
): Promise<ConfirmationTokenPayload | null> {
  const supplied = confirmationToken
    ? verifyConfirmationToken(confirmationToken, eventSlug)
    : null;
  if (supplied?.rid === registrationId) return supplied;
  try {
    const store = await cookies();
    const raw = store.get(confirmationCapabilityCookieName(registrationId))?.value;
    const payload = raw ? verifyConfirmationToken(raw, eventSlug) : null;
    return payload?.rid === registrationId ? payload : null;
  } catch {
    return null;
  }
}

async function loadOwnedRegistration(
  eventSlug: string,
  registrationId: string,
  confirmationToken?: string | null
) {
  if (!validId(eventSlug) || !validId(registrationId)) return null;
  // Scope the lookup to eligible owners, then require signed confirmation
  // proof for anonymous access. A registration id alone is never proof.
  const user = await getCurrentUser().catch(() => null);
  const actorId = user?.id?.trim() ?? '';
  const anonymousProof = await readAnonymousOwnerProof(eventSlug, registrationId, confirmationToken);
  const hasAnonProof = anonymousProof !== null;
  const registration = await prisma.registration.findFirst({
    where: actorId
      ? hasAnonProof
        ? {
            id: registrationId,
            event: { slug: eventSlug },
            OR: [
              { clerkUserId: actorId },
              { clerkUserId: { startsWith: 'anon_' } },
            ],
          }
        : {
            id: registrationId,
            event: { slug: eventSlug },
            clerkUserId: actorId,
          }
      : {
          id: registrationId,
          event: { slug: eventSlug },
          OR: [
            { clerkUserId: null },
            { clerkUserId: { startsWith: 'anon_' } },
          ],
        },
    select: {
      id: true,
      clerkUserId: true,
      transferCount: true,
      email: true,
      phone: true,
      smsConsent: true,
      emailVerifiedAt: true,
      phoneVerifiedAt: true,
      emailVerifyExpiresAt: true,
      phoneVerifyExpiresAt: true,
    },
  });
  if (!registration) return null;
  // A transferred ticket cannot fall back to a bare id or an earlier holder's cookie.
  // Real account ownership remains independent of confirmation capabilities.
  if (registration.clerkUserId !== actorId) {
    const count = registration.transferCount ?? 0;
    if ((hasAnonProof || count > 0) && (!anonymousProof || (anonymousProof.tc ?? 0) !== count)) {
      return null;
    }
  }

  const provenAnonymousOwnerId =
    hasAnonProof && registration.clerkUserId?.startsWith('anon_')
      ? registration.clerkUserId
      : null;

  if (
    !canAccessRegistrationAsOwner({
      registrationClerkUserId: registration.clerkUserId,
      actorClerkUserId: user?.id ?? null,
      provenAnonymousOwnerId,
      hasAnonymousOwnerProof: hasAnonProof,
    })
  ) {
    return null;
  }
  return { registration, user };
}

// server-action-guard: public — public page /events/[eventSlug]/verify rate-limits public:verify-email, rejects bots, and verifies the email token
export async function verifyEmailTokenAction(input: {
  eventSlug: string;
  token: string;
}): Promise<{
  outcome: VerifyOutcome;
  message: string;
  /**
   * Mint confirmation URLs only for ok or already_verified outcomes, even if other outcomes carry a
   * registration ID. Sign them on the server so node:crypto never enters the client bundle.
   */
  confirmationUrl?: string;
}> {
  const rl = await assertPublicActionRateLimit(
    'public:verify-email',
    'publicForm'
  );
  if (!rl.ok) {
    return { outcome: 'invalid', message: rl.error };
  }

  const bot = await assertNotBot();
  if (!bot.ok) {
    return { outcome: 'invalid', message: bot.error };
  }

  if (!validEventSlug(input.eventSlug) || !input.token?.trim()) {
    return {
      outcome: 'invalid',
      message: verifyOutcomeMessage('email', 'invalid'),
    };
  }
  const result = await applyEmailVerification({
    token: input.token.trim(),
    eventSlug: input.eventSlug,
  });
  const confirmationUrl =
    result.registrationId &&
    (result.outcome === 'ok' || result.outcome === 'already_verified')
      ? buildConfirmationUrl(input.eventSlug, result.registrationId, { transferCount: result.transferCount })
      : undefined;
  return {
    outcome: result.outcome,
    message: verifyOutcomeMessage('email', result.outcome),
    confirmationUrl,
  };
}

// server-action-guard: public — public page /events/[eventSlug]/verify rate-limits public:verify-phone
export async function verifyPhoneCodeAction(input: {
  eventSlug: string;
  registrationId: string;
  code: string;
  /** HMAC confirmation token; never a bare owner id. */
  confirmationToken?: string | null;
}): Promise<{ outcome: VerifyOutcome; message: string; error?: string }> {
  const rl = await assertPublicActionRateLimit(
    'public:verify-phone',
    'publicSensitive'
  );
  if (!rl.ok) {
    return { outcome: 'invalid', message: rl.error, error: rl.error };
  }

  const owned = await loadOwnedRegistration(
    input.eventSlug,
    input.registrationId,
    input.confirmationToken
  );
  if (!owned) {
    return {
      outcome: 'invalid',
      message: 'You can only verify contact details for your own registration.',
      error: 'You can only verify contact details for your own registration.',
    };
  }

  const result = await applyPhoneVerification({
    registrationId: input.registrationId,
    eventSlug: input.eventSlug,
    code: input.code ?? '',
  });
  return {
    outcome: result.outcome,
    message: verifyOutcomeMessage('phone', result.outcome),
  };
}

// server-action-guard: public — public page /events/[eventSlug]/verify rate-limits public:verify-resend
export async function resendContactVerificationAction(input: {
  eventSlug: string;
  registrationId: string;
  channel: 'email' | 'phone';
  /** HMAC confirmation token; never a bare owner id. */
  confirmationToken?: string | null;
}): Promise<{
  data?: {
    delivery: DeliveryStatus;
    message: string;
  };
  error?: string;
}> {
  const rl = await assertPublicActionRateLimit(
    'public:verify-resend',
    'publicSensitive'
  );
  if (!rl.ok) return { error: rl.error };

  const owned = await loadOwnedRegistration(
    input.eventSlug,
    input.registrationId,
    input.confirmationToken
  );
  if (!owned) {
    return {
      error: 'You can only resend verification for your own registration.',
    };
  }

  const { registration } = owned;
  if (input.channel === 'email' && registration.emailVerifiedAt) {
    return { data: { delivery: 'already_verified', message: 'Email is already verified.' } };
  }
  if (input.channel === 'phone') {
    if (!registration.phone || registration.smsConsent !== true) {
      return {
        error: 'Phone verification is only available when SMS consent was given at registration.',
      };
    }
    if (registration.phoneVerifiedAt) {
      return {
        data: {
          delivery: 'already_verified',
          message: 'Phone is already verified.',
        },
      };
    }
  }

  const delivery = await issueAndSendContactVerification({
    registrationId: registration.id,
    channels: input.channel,
  });
  const status =
    input.channel === 'email' ? delivery.email : delivery.phone;

  if (status === 'sent') {
    return {
      data: {
        delivery: status,
        message:
          input.channel === 'email'
            ? 'We sent a new verification link to your email.'
            : 'We sent a new verification code by SMS.',
      },
    };
  }
  if (status === 'skipped_unconfigured' || status === 'failed') {
    // Tokens/codes were still generated when possible; surface a clear state.
    return {
      data: {
        delivery: status,
        message:
          input.channel === 'email'
            ? 'Email verification is temporarily unavailable. Contact the event organizer if you need help confirming your address.'
            : 'SMS verification is temporarily unavailable. Contact the event organizer if you need help confirming your phone number.',
      },
    };
  }
  if (status === 'already_verified') {
    return {
      data: {
        delivery: status,
        message:
          input.channel === 'email'
            ? 'Email is already verified.'
            : 'Phone is already verified.',
      },
    };
  }
  return { error: 'Verification could not be started for this registration.' };
}

// server-action-guard: public — public page /events/[eventSlug]/verify rate-limits public:verify-status
export async function getContactVerificationStatusAction(input: {
  eventSlug: string;
  registrationId: string;
  /** HMAC confirmation token; never a bare owner id. */
  confirmationToken?: string | null;
}): Promise<{
  data?: {
    email: string;
    phone: string | null;
    smsConsent: boolean;
    emailVerified: boolean;
    phoneVerified: boolean;
    emailPending: boolean;
    phonePending: boolean;
    resendConfigured: boolean;
    twilioConfigured: boolean;
  };
  error?: string;
}> {
  const rl = await assertPublicActionRateLimit(
    'public:verify-status',
    'publicSensitive'
  );
  if (!rl.ok) return { error: rl.error };

  const owned = await loadOwnedRegistration(
    input.eventSlug,
    input.registrationId,
    input.confirmationToken
  );
  if (!owned) {
    return {
      error: 'You can only view verification status for your own registration.',
    };
  }
  const { registration } = owned;
  const { isResendConfigured } = await import('@/lib/resend');
  const { isTwilioConfigured } = await import('@/lib/twilio');
  const phoneDigits = registration.phone?.replace(/\D/g, '') ?? '';
  return {
    data: {
      email: registration.email.includes('@')
        ? `${registration.email[0]}***@${registration.email.split('@').pop()}`
        : '***',
      phone: registration.phone
        ? `***${phoneDigits.length > 4 ? phoneDigits.slice(-4) : ''}`
        : null,
      smsConsent: registration.smsConsent === true,
      emailVerified: Boolean(registration.emailVerifiedAt),
      phoneVerified: Boolean(registration.phoneVerifiedAt),
      emailPending: !registration.emailVerifiedAt,
      phonePending:
        Boolean(registration.phone) &&
        registration.smsConsent === true &&
        !registration.phoneVerifiedAt,
      resendConfigured: isResendConfigured(),
      twilioConfigured: isTwilioConfigured(),
    },
  };
}
