/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001: what a public caller sees when their registration hits an existing
 * active one.
 *
 * Owner decision (Mark Hinkle, 2026-09-12): say it plainly and email the
 * ticket. Everyone, signed in or not, gets the explicit "already registered"
 * message and code, and the registrant's stored address gets the throttled
 * recovery email. That means anyone can learn from a public form whether an
 * email is registered for an event; this is an accepted risk. The email only
 * ever goes to the stored address.
 *
 * `verifiedOwner` stays separate because claiming unowned rows still requires
 * a signed-in caller whose verified email matches.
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
