/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * GDPR/CCPA data-subject rights: export + erase/anonymize.
 *
 * Erasure anonymizes PII in place (no hard deletes) so financial/order
 * referential integrity is preserved. Completion follows catalog verification. Export uses the requested
 * email, provider-verified account IDs, and owned parent records. Independent
 * identity copies also require a matching pre-erasure parent email; phone-only
 * matches do not establish ownership.
 */

export type {
  DataSubjectRequestType,
  DataSubjectRequestStatus,
  DataSubjectDb,
  DataSubjectTransactionalDb,
  RegistrationPiiSnapshot,
  VolunteerProfilePiiSnapshot,
  EraseDataSubjectResult,
} from './subject';
export {
  REDACTED_NAME,
  REDACTED_VOLUNTEER_GRANT_TEXT,
  VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR,
  VolunteerWaiverErasureManualReviewError,
  ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
  normalizeSubjectEmail,
  isValidSubjectEmail,
  anonymizeEmail,
  isAnonymizedEmail,
  isRegistrationErased,
  registrationErasureUpdate,
  subjectEmailLookupValues,
  isVolunteerProfileErased,
  isVolunteerGrantTextRedacted,
  volunteerErasedAlias,
  volunteerProfileErasureUpdate,
} from './subject';

export type {
  DataSubjectExportBundle,
  ExportDataSubjectResult,
} from './export';
export {
  filterExportRowsToSubject,
  exportDataSubject,
} from './export';

export { eraseDataSubject } from './erase';
