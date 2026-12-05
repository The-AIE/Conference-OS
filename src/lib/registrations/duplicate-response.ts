/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Return the explicit already-registered message to signed-in and anonymous callers and send
 * throttled recovery mail only to the registration's stored address, accepting that the public form
 * reveals whether an email is registered for an event. Keep verifiedOwner separate because claiming
 * unowned rows still requires a signed-in account with a matching verified email.
 */

import type { VerifiedEmailSource } from '@/lib/identity/verified-emails';
import { callerHasVerifiedEmail } from '@/lib/people/normalize';
import {
  ALREADY_REGISTERED_CODE,
  ALREADY_REGISTERED_MESSAGE,
  type AlreadyRegisteredError,
} from '@/lib/registrations/existing';
import { scheduleRegistrationRecoveryEmail } from '@/lib/registrations/recovery-email';

export type DuplicateRegistrationResponse = {
  error: typeof ALREADY_REGISTERED_MESSAGE;
  code: typeof ALREADY_REGISTERED_CODE;
  /** Signed in with this email verified (primary or secondary): may run the claim. */
  verifiedOwner: boolean;
};

export function respondToDuplicateRegistration(
  error: AlreadyRegisteredError,
  actor: VerifiedEmailSource | null | undefined,
  submittedEmail: string | null | undefined,
): DuplicateRegistrationResponse {
  scheduleRegistrationRecoveryEmail(error.existingRegistrationId);
  return {
    error: ALREADY_REGISTERED_MESSAGE,
    code: ALREADY_REGISTERED_CODE,
    verifiedOwner: callerHasVerifiedEmail(actor, submittedEmail),
  };
}
