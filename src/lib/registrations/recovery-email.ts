/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * When an email already has an active registration, notify the address stored on that registration
 * at most once per event and email every ten minutes.
 */

import { createHash } from 'node:crypto';
import { after } from 'next/server';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { normalizeEmail } from '@/lib/people/normalize';
import { checkRateLimit } from '@/lib/rate-limit';
import { sendRegistrationRecoveryEmail } from '@/lib/registration-confirmation-email';

const log = createLogger('registration-recovery-email');

export const REGISTRATION_RECOVERY_WINDOW_MS = 10 * 60_000;

export async function deliverRegistrationRecoveryEmail(
  registrationId: string,
  now: number = Date.now(),
): Promise<'sent' | 'throttled' | 'missing' | 'failed'> {
  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      transferCount: true,
      email: true,
      firstName: true,
      eventId: true,
      event: { select: { name: true, slug: true } },
    },
  });
  const normalized = normalizeEmail(registration?.email);
  if (!registration || !normalized) return 'missing';

  // Hashed so the rate-limit store never holds the address.
  const throttle = await checkRateLimit({
    bucket: 'email:registration-recovery',
    key: createHash('sha256').update(`${registration.eventId}:${normalized}`).digest('hex'),
    limit: 1,
    windowMs: REGISTRATION_RECOVERY_WINDOW_MS,
    now,
    failOpenOnBackendError: false,
  });
  if (!throttle.allowed) return 'throttled';

  const delivery = await sendRegistrationRecoveryEmail({
    to: registration.email.trim(),
    firstName: registration.firstName,
    eventName: registration.event.name,
    eventSlug: registration.event.slug,
    registrationId: registration.id,
    transferCount: registration.transferCount,
    windowStart: Math.floor(now / REGISTRATION_RECOVERY_WINDOW_MS),
  });
  return delivery.sent ? 'sent' : 'failed';
}

/** Never throws and never delays the caller's response. */
export function scheduleRegistrationRecoveryEmail(registrationId: string): void {
  const task = async () => {
    try {
      await deliverRegistrationRecoveryEmail(registrationId);
    } catch (error) {
      log.error('Registration recovery email failed:', error instanceof Error ? error.name : 'unknown');
    }
  };
  try {
    after(task);
  } catch {
    // Outside a request scope (scripts, some tests): run detached.
    void task();
  }
}
