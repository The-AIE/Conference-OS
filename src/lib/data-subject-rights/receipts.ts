/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isDeepStrictEqual } from 'node:util';
import { rewriteReceiptEmails } from './redact';
import { subjectEmailLookupValues } from './alias';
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
  const rewritten = rewriteReceiptEmails(source, context.subjectEmail) as Record<string, unknown>;
  const evidence = rewritten as Record<string, unknown>;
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
  const safe = receiptSchema.safeParse(evidence);
  let canonical: z.output<typeof receiptSchema>;
  if (safe.success) canonical = safe.data;
  else {
    const known = new Set<string>([...countNames, 'subjectEmail', 'subjectKey', 'anonymizedEmail', 'requestId', 'alreadyErased', 'registrationIds', 'volunteerProfileIds', 'from', 'to', 'code', 'type', 'reason', 'detail', 'context', 'notes', 'name', 'phone']);
    if (Object.keys(evidence).some(name => !known.has(name))) return fail();
    if (!('subjectEmail' in evidence) && !('subjectKey' in evidence) && action !== WATCHDOG_PROCESS_ACTION) return fail();
    if (evidence.from !== undefined && evidence.from !== 'PROCESSING') return fail();
    if (evidence.to !== undefined && evidence.to !== 'FAILED') return fail();
    if (evidence.code !== undefined && evidence.code !== 'ERR_JOB_004') return fail();
    if (evidence.type !== undefined && evidence.type !== 'ERASURE' && evidence.type !== 'EXPORT') return fail();
    const counts = Object.fromEntries(countNames.filter(name => evidence[name] !== undefined).map(name => [name, evidence[name]]));
    canonical = processReceipt({ subjectEmail: context.subjectEmail, requestId,
      status: action === WATCHDOG_PROCESS_ACTION ? 'FAILED' : 'COMPLETED',
      ...(action === WATCHDOG_PROCESS_ACTION ? { reason: 'ERR_JOB_004' as const } : {}), counts,
    });
  }
  const delta: Record<string, unknown> = {};
  if (!isDeepStrictEqual(source, canonical)) delta[field] = canonical;
  if (model === 'AuditLog' && row.ip != null) delta.ip = null;
  // createdAt and DomainEvent.dispatchedAt deliberately never appear in a delta.
  return delta;
}
