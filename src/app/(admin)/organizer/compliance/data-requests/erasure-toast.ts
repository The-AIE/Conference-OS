/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Success toast copy. Volunteer counters stay visible when registrations are zero. */
export function erasureSuccessToast(result: {
  reason?: 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' | 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' | 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY';
  alreadyErased: boolean;
  registrationsUpdated: number;
  volunteerProfilesUpdated: number;
  volunteerBenefitGrantsUpdated: number;
}): string {
  if (result.reason === 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY') return `Erasure completed for this address only. ${result.reason}: the identity provider returned an unsupported account identifier; verify the account with the operator before retrying.`;
  if (result.reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY') return `Erasure completed for this address only. ${result.reason}: Account-keyed rows cannot be erased through this screen while the account identifier is unsupported. Resubmitting a verified address still retains those rows. Verify the account with the operator; account-wide erasure requires a supported account identifier or provider integration.`;
  if (result.reason) {
    return `Erasure completed. ${result.reason}: linked account rows were retained. Ask the subject to verify that address on the account that owns the retained rows in the identity provider, then submit the erasure as the operator for a verified address of that account. Retrying the same unverified address returns UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED and retains those rows.`;
  }
  if (result.alreadyErased) {
    return 'Erasure completed (already anonymized or no records — idempotent).';
  }
  return `Erasure completed. ${result.registrationsUpdated} registration(s), ${result.volunteerProfilesUpdated} volunteer profile(s), ${result.volunteerBenefitGrantsUpdated} volunteer benefit grant(s) anonymized.`;
}
