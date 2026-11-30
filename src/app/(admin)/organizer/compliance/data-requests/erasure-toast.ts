/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { EraseDataSubjectResult } from "@/lib/data-subject-rights/subject";

/** Success toast copy. Volunteer counters stay visible when registrations are zero. */
export function erasureSuccessToast(result: {
  reason?: EraseDataSubjectResult["reason"];
  alreadyErased: boolean;
  registrationsUpdated: number;
  volunteerProfilesUpdated: number;
  volunteerBenefitGrantsUpdated: number;
}): string {
  if (result.reason?.endsWith('COPIED_IDENTITY_ROWS_RETAINED')) {
    const reason = result.reason === 'COPIED_IDENTITY_ROWS_RETAINED' ? undefined
      : result.reason.slice(0, -'; COPIED_IDENTITY_ROWS_RETAINED'.length) as typeof result.reason;
    return erasureSuccessToast({ ...result, reason }) + " COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.";
  }
  if (result.reason?.startsWith('PHONE_ONLY_ROWS_RETAINED')) {
    const accountReason = result.reason === 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' as const
      : result.reason === 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const
        : result.reason === 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const : undefined;
    return "Erasure completed. PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it." + (accountReason ? " " + erasureSuccessToast({ ...result, reason: accountReason }) : "");
  }
  if (result.reason === 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY') return `Erasure completed for this address only. ${result.reason}: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.`;
  if (result.reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY') return `Erasure completed for this address only. ${result.reason}: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.`;
  if (result.reason) {
    return `Erasure completed. ${result.reason}: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.`;
  }
  if (result.alreadyErased) {
    return 'Erasure completed (already anonymized or no records — idempotent).';
  }
  return `Erasure completed. ${result.registrationsUpdated} registration(s), ${result.volunteerProfilesUpdated} volunteer profile(s), ${result.volunteerBenefitGrantsUpdated} volunteer benefit grant(s) anonymized.`;
}
