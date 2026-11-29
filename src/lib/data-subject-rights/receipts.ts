/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from 'zod';
import { subjectLedgerKey } from './alias';
import { DATA_SUBJECT_PROCESS_ACTIONS } from './email-lookup';

export const [ERASURE_PROCESS_ACTION, EXPORT_PROCESS_ACTION, WATCHDOG_PROCESS_ACTION, VERIFIED_PROCESS_ACTION] = DATA_SUBJECT_PROCESS_ACTIONS;
// No caller-controlled token can approach the 254-byte indexed token limit.
const token = z.string().max(128).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
const countNames = [
  'registrationsUpdated', 'scholarshipApplicationsUpdated', 'virtualRegistrationsUpdated',
  'ticketOrdersUpdated', 'groupSeatsUpdated', 'cfpSubmissionsUpdated', 'speakerCommsUpdated',
  'volunteerProfilesUpdated', 'volunteerBenefitGrantsUpdated', 'registrationCount',
  'scholarshipCount', 'virtualRegistrationCount', 'ticketOrderCount', 'cfpSubmissionCount',
  'volunteerProfileCount', 'volunteerBenefitGrantCount', 'volunteerWaiverAcceptanceCount', 'ageMinutes',
] as const;
const receiptSchema = z.object({
  subjectKey: z.string().regex(/^dsr1\.[0-9a-f]{64}$/),
  requestId: token,
  status: z.enum(['PROCESSING', 'COMPLETED', 'FAILED']),
  counts: z.partialRecord(z.enum(countNames), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).default({}),
  reason: z.enum(['ERR_JOB_004', 'ERASURE_FAILED', 'EXPORT_FAILED', 'VERIFIED']).optional(),
  pass: z.number().int().min(1).max(3).optional(),
  verifiedAt: z.iso.datetime().optional(),
}).strict();
type ReceiptInput = Omit<z.input<typeof receiptSchema>, 'subjectKey'> & { subjectEmail: string };

/** Only enumerated evidence reaches storage; no free text, snapshots or row-id arrays. */
export function processReceipt(input: ReceiptInput) {
  const { subjectEmail, ...evidence } = input;
  return receiptSchema.parse({ ...evidence, subjectKey: subjectLedgerKey(subjectEmail) });
}

/** Provider IDs are operator evidence; mailboxes and free-form display names are not. */
export function processActor(value: string | null): string {
  if (value === null) return 'unknown';
  return z.string().max(128).regex(/^(?:user_[A-Za-z0-9_-]+|admin(?:_[A-Za-z0-9_-]+)?|unknown)$/).parse(value);
}
