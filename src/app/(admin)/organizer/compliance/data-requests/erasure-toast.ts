/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { COPIED_IDENTITY_RETENTION_NOTE, PHONE_ONLY_RETENTION_NOTE, UNSUPPORTED_ACCOUNT_NOTE, COMBINED_ACCOUNT_NOTE, UNVERIFIED_ACCOUNT_NOTE } from "@/lib/data-subject-rights/retention";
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
    return erasureSuccessToast({ ...result, reason }) + ` ${COPIED_IDENTITY_RETENTION_NOTE}`;
  }
  if (result.reason?.startsWith('PHONE_ONLY_ROWS_RETAINED')) {
    const accountReason = result.reason === 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' as const
      : result.reason === 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const
        : result.reason === 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const : undefined;
    return `Erasure completed. ${PHONE_ONLY_RETENTION_NOTE}` + (accountReason ? " " + erasureSuccessToast({ ...result, reason: accountReason }) : "");
  }
  if (result.reason === 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY') return `Erasure completed for this address only. ${UNSUPPORTED_ACCOUNT_NOTE}`;
  if (result.reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY') return `Erasure completed for this address only. ${COMBINED_ACCOUNT_NOTE}`;
  if (result.reason) {
    return `Erasure completed. ${UNVERIFIED_ACCOUNT_NOTE}`;
  }
  if (result.alreadyErased) {
    return 'Erasure completed (already anonymized or no records — idempotent).';
  }
  return `Erasure completed. ${result.registrationsUpdated} registration(s), ${result.volunteerProfilesUpdated} volunteer profile(s), ${result.volunteerBenefitGrantsUpdated} volunteer benefit grant(s) anonymized.`;
}
