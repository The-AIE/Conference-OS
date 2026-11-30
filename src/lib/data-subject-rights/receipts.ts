/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isDeepStrictEqual } from 'node:util';
import { rewriteReceiptEmails } from './redact';
import { z } from 'zod';
import { subjectLedgerKey, subjectEmailLookupValues, processActor } from './alias';
import { DATA_SUBJECT_PROCESS_ACTIONS, ERASURE_PROCESS_ACTION, EXPORT_PROCESS_ACTION, WATCHDOG_PROCESS_ACTION } from './email-lookup';
export { ERASURE_PROCESS_ACTION, EXPORT_PROCESS_ACTION, WATCHDOG_PROCESS_ACTION };
export const ERASURE_VERIFIED_ACTION = DATA_SUBJECT_PROCESS_ACTIONS[3];
// No caller-controlled token can approach the 254-byte indexed token limit.
const token = z.string().max(128).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
const countNames = [
  'registrationsUpdated', 'scholarshipApplicationsUpdated', 'virtualRegistrationsUpdated',
  'ticketOrdersUpdated', 'groupSeatsUpdated', 'cfpSubmissionsUpdated', 'speakerCommsUpdated',
  'volunteerProfilesUpdated', 'volunteerBenefitGrantsUpdated', 'registrationCount',
  'scholarshipCount', 'virtualRegistrationCount', 'ticketOrderCount', 'cfpSubmissionCount',
  'volunteerProfileCount', 'volunteerBenefitGrantCount', 'volunteerWaiverAcceptanceCount', 'ageMinutes', 'rowsUpdated',
] as const;
const receiptSchema = z.object({
  subjectKey: z.string().regex(/^dsr1\.[0-9a-f]{64}$/),
  requestId: token,
  status: z.enum(['PROCESSING', 'COMPLETED', 'FAILED']),
  formatVersion: z.literal(2).optional(),
  completedAt: z.iso.datetime().optional(),
  modelCounts: z.record(z.enum([
    'Registration', 'RegistrationAnswer', 'ScholarshipApplication', 'VirtualRegistration', 'TicketOrder',
    'GroupSeat', 'CfpSubmission', 'SpeakerComm', 'VolunteerProfile', 'VolunteerBenefitGrant',
    'GroupOrder', 'SpeakerApplicant', 'SupportChat', 'NewsletterSubscriber', 'BroadcastRecipient',
    'VolunteerSignup', 'SessionSignup', 'SponsorCompTicket', 'CfpReviewer', 'EulaAcceptance',
    'BugReport', 'AttendeeConsent', 'CommPreference', 'Invitee', 'CrmContact',
    'CrmContactEnrichment', 'CrmContactLink', 'PushSubscription', 'EventMember', 'CeProgramRole',
    'SupportCase', 'SupportCaseParticipant', 'MediaRegistration', 'Lead', 'OrgPartnerContact',
    'PartnerOnboardingInvite', 'DirectoryProfile', 'DirectoryConnectToken', 'UserProfile', 'CeParticipantProfile',
    'TermsAcceptance', 'SessionReview', 'EventReview', 'DirectoryConnection', 'MessageBlock',
    'Session', 'SessionSpeaker', 'UserBadge', 'KarmaLedgerEntry', 'McpOAuthAuthorizationCode',
    'DomainEvent', 'AuditLog',
  ]), z.number().int().nonnegative().max(5_000)).optional(),
  verifiedAt: z.iso.datetime().optional(),
  pass: z.number().int().min(1).max(3).optional(),
  counts: z.partialRecord(z.enum(countNames), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).default({}),
  reason: z.enum(['ERR_JOB_004', 'ERASURE_FAILED', 'ERASURE_TRANSACTION_TIMEOUT', 'ERASURE_VERIFICATION_INCOMPLETE', 'ERASURE_ROW_LIMIT_EXCEEDED', 'EXPORT_FAILED', 'PHONE_ONLY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED']).optional(),
}).strict().refine(value => value.formatVersion === undefined ? value.modelCounts === undefined && value.completedAt === undefined : value.status === 'COMPLETED' && value.modelCounts !== undefined && value.completedAt !== undefined).refine(value => value.verifiedAt ? value.status === 'COMPLETED' && value.pass !== undefined : value.status === 'PROCESSING' ? value.pass !== undefined : value.pass === undefined);
type ReceiptInput = Omit<z.input<typeof receiptSchema>, 'subjectKey' | 'modelCounts'> & { subjectEmail: string; modelCounts?: Record<string, number> };

/** Only enumerated evidence reaches storage; no free text, snapshots or row-id arrays. */
export function processReceipt(input: ReceiptInput) {
  const { subjectEmail, ...evidence } = input;
  return receiptSchema.parse({ ...evidence, subjectKey: subjectLedgerKey(subjectEmail) });
}

export { processActor } from './alias';

type ReceiptRow = Record<string, unknown>;
type ReceiptContext = { subjectEmail: string; requestIds: readonly string[] };
/** Prepare a safe delta only after request linkage and every subject reference agree.
 * The executor must re-read and call this inside its write transaction. This pure
 * helper does not discover or mutate historical receipts on its own.
 */
export function canonicalReceiptDelta(model: 'AuditLog' | 'DomainEvent', row: ReceiptRow, context: ReceiptContext): Record<string, unknown> {
  const fail = () => { throw new Error('Unverifiable process evidence'); };
  if (model !== 'AuditLog' && model !== 'DomainEvent') return fail();
  if (model === 'DomainEvent' && row.dispatchedAt != null &&
      (!(row.dispatchedAt instanceof Date) || !Number.isFinite(row.dispatchedAt.getTime()))) return fail();
  const action = model === 'AuditLog' ? row.action : row.name;
  if (!DATA_SUBJECT_PROCESS_ACTIONS.some(value => value === action)) return fail();
  if (!(row.createdAt instanceof Date) || !Number.isFinite(row.createdAt.getTime())) return fail();
  token.parse(row.id);
  if (row.eventId != null) token.parse(row.eventId);
  const systemActors = ['data-subject-erasure', 'data-subject-request-watchdog'];
  if (row.actorType === 'SYSTEM') {
    if (!systemActors.includes(String(row.actorId))) return fail();
  } else if (row.actorType === 'HUMAN') {
    if (typeof row.actorId !== 'string') return fail();
    processActor(row.actorId);
  } else return fail();
  const field = model === 'AuditLog' ? 'diff' : 'payload';
  const source = row[field];
  if (!source || typeof source !== 'object' || Array.isArray(source)) return fail();
  const key = subjectLedgerKey(context.subjectEmail);
  const evidence = rewriteReceiptEmails(source, context.subjectEmail) as Record<string, unknown>;
  const requestId = model === 'AuditLog' ? row.entityId : evidence.requestId;
  if (model === 'AuditLog' && row.entityType !== 'DataSubjectRequest') return fail();
  if (typeof requestId !== 'string' || !context.requestIds.includes(requestId)) return fail();
  if (evidence.requestId !== undefined && evidence.requestId !== requestId) return fail();
  for (const name of ['subjectEmail', 'subjectKey']) {
    if (evidence[name] !== undefined && evidence[name] !== key) return fail();
  }
  // Compatible legacy metadata is discarded, but cannot conceal a second subject.
  const aliases = subjectEmailLookupValues(context.subjectEmail);
  const inspect = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.includes('@') && !aliases.includes(value)) return fail();
      if ([...value.matchAll(/dsr1\.[0-9a-f]{64}/g)].some(match => match[0] !== key)) return fail();
    } else if (Array.isArray(value)) value.forEach(inspect);
    else if (value && typeof value === 'object') Object.entries(value).forEach(([name, item]) => { inspect(name); inspect(item); });
  };
  inspect(evidence);
  const isErasure = action === ERASURE_PROCESS_ACTION || action === ERASURE_VERIFIED_ACTION;
  const failureReason = action === WATCHDOG_PROCESS_ACTION ? 'ERR_JOB_004' : isErasure ? 'ERASURE_FAILED' : 'EXPORT_FAILED';
  const safe = receiptSchema.safeParse(evidence);
  if ((action === ERASURE_VERIFIED_ACTION) !== (safe.success && safe.data.verifiedAt !== undefined)) return fail();
  let canonical: z.output<typeof receiptSchema>;
  if (safe.success) canonical = safe.data;
  else {
    const known = new Set<string>([...countNames, 'subjectEmail', 'subjectKey', 'anonymizedEmail', 'requestId', 'alreadyErased', 'registrationIds', 'volunteerProfileIds', 'from', 'to', 'code', 'type', 'reason', 'detail', 'context', 'notes', 'name', 'phone']);
    if (Object.keys(evidence).some(name => !known.has(name))) return fail();
    if (!('subjectEmail' in evidence) && !('subjectKey' in evidence) && action !== WATCHDOG_PROCESS_ACTION) return fail();
    if (evidence.from !== undefined && evidence.from !== 'PROCESSING') return fail();
    if (evidence.to !== undefined && evidence.to !== 'FAILED') return fail();
    if (evidence.type !== undefined && evidence.type !== 'ERASURE' && evidence.type !== 'EXPORT') return fail();
    // The watchdog retires both request types; other actions identify one type.
    if (evidence.type !== undefined && action !== WATCHDOG_PROCESS_ACTION && evidence.type !== (isErasure ? 'ERASURE' : 'EXPORT')) return fail();
    const counts = Object.fromEntries(countNames.filter(name => evidence[name] !== undefined).map(name => [name, evidence[name]]));
    const failed = action === WATCHDOG_PROCESS_ACTION || evidence.to === 'FAILED' || ['reason', 'detail', 'code'].some(field => Object.hasOwn(evidence, field));
    canonical = processReceipt({ subjectEmail: context.subjectEmail, requestId,
      status: failed ? 'FAILED' : 'COMPLETED',
      ...(failed ? { reason: failureReason } : {}), counts,
    });
  }
  if (canonical.status === 'FAILED' && canonical.reason !== failureReason) return fail();
  if (canonical.status === 'COMPLETED' && (action === WATCHDOG_PROCESS_ACTION || canonical.reason !== undefined &&
      (!isErasure || !['PHONE_ONLY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED', 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY; COPIED_IDENTITY_ROWS_RETAINED'].includes(canonical.reason)))) return fail();
  const delta: Record<string, unknown> = {};
  if (!isDeepStrictEqual(source, canonical)) delta[field] = canonical;
  if (model === 'AuditLog' && row.ip != null) delta.ip = null;
  // createdAt and DomainEvent.dispatchedAt deliberately never appear in a delta.
  return delta;
}
