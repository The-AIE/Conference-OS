/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import { exportDataSubject } from '@/lib/data-subject-rights';
import { subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import { sealJsonField, FIELD_AAD } from '@/lib/field-encryption';
import { toRegistrationAnswerCreateRows } from '@/lib/registration-answer-encryption';
import { randomBytes } from 'node:crypto';
import { exportDatabase as database } from '../helpers/data-subject-export-db';
import { exportRow, email, foreign, date } from '../helpers/data-subject-export-db';

const input = { subjectEmail: email, requestedByClerkId: 'user_operator' };
const run = (state: ReturnType<typeof database>) => exportDataSubject(state.db, input);
beforeEach(() => { vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]); });
afterEach(() => vi.unstubAllEnvs());

it.each(['GroupSeat', 'SpeakerComm', 'NewsletterSubscriber'])('counts a %s-only export and preserves source rows', async model => {
  const delegate = model[0].toLowerCase() + model.slice(1);
  const state = database({ [delegate]: [exportRow(model)] });
  const before = structuredClone(state.rows(delegate));
  const result = await run(state);
  expect(result.alreadyEmpty).toBe(false);
  expect(result.bundle.models[model]).toHaveLength(1);
  expect(result.bundle.models[model][0].id).toBe('row-1');
  expect(state.rows(delegate)).toEqual(before);
  expect(JSON.parse(result.json)).toEqual(result.bundle);
  expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email), status: 'COMPLETED', notes: 'Export completed.' });
  expect(state.rows('auditLog')[0].diff).toMatchObject({ subjectKey: subjectLedgerKey(email), formatVersion: 2, modelCounts: { [model]: 1 } });
});

it('projects the public JSON, CSV and legacy arrays without foreign structured identities or relations', async () => {
  const privateText = `${foreign} +45 20.25.55.01 Bob Brown`;
  const registration = { ...exportRow('Registration'), clerkUserId: 'user_Bob', ticketOrder: { purchaserEmail: foreign }, groupSeat: { claimToken: 'private-capability' } };
  const state = database({ registration: [registration, exportRow('Registration', true)],
    cfpSubmission: [exportRow('CfpSubmission', true)],
    ticketOrder: [{ ...exportRow('TicketOrder'), purchaserEmail: foreign, billingEmail: email, purchaserFirstName: privateText, billingContactName: privateText, billingAddress: privateText }],
    speakerComm: [{ ...exportRow('SpeakerComm'), body: privateText }],
    bugReport: [{ ...exportRow('BugReport'), pageContext: { [foreign]: { [privateText]: privateText } }, reporterName: privateText }],
    auditLog: [{ ...exportRow('AuditLog'), actorId: email, action: 'ordinary', diff: { recipients: { [foreign]: privateText } } }],
    domainEvent: [{ ...exportRow('DomainEvent'), actorId: email, name: 'ordinary', payload: { [privateText]: privateText } }],
  });
  const result = await run(state);
  for (const artifact of [result.json, result.csv, JSON.stringify(result.bundle)]) {
    for (const forbidden of [foreign, '+45 20.25.55.01', 'Bob Brown', 'private-capability', 'user_Bob']) expect(artifact).not.toContain(forbidden);
  }
  expect(result.bundle.cfpSubmissions).toEqual([]);
  expect(result.bundle.registrations).toEqual(result.bundle.models.Registration);
  expect(result.bundle.ticketOrders).toEqual(result.bundle.models.TicketOrder);
  expect(result.bundle.models.TicketOrder[0].billingContactName).toBe('[redacted]');
});

it.each([false, true])('attributes account-keyed CFP only with verified account evidence: %s', async verified => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(verified ? ['user_Bob'] : []);
  const state = database({ registration: [{ ...exportRow('Registration'), clerkUserId: 'user_Bob' }], cfpSubmission: [exportRow('CfpSubmission', true)] });
  const result = await run(state);
  expect(result.bundle.cfpSubmissions).toHaveLength(verified ? 1 : 0);
});

it('exports purchaser-authored billing text only to the purchaser', async () => {
  const order = { ...exportRow('TicketOrder'), billingEmail: foreign, billingContactName: 'Purchaser supplied billing name' };
  const result = await run(database({ ticketOrder: [order] }));
  expect(result.bundle.models.TicketOrder[0].billingContactName).toBe(order.billingContactName);
  expect(result.bundle.models.TicketOrder[0].billingEmail).toBe('[redacted]');
});

it('opens answers without emitting sealed values and excludes signed waiver contents', async () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const sealed = sealJsonField('subject answer', FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
  expect(sealed.startsWith('enc:v1:')).toBe(true);
  const state = database({ registration: [exportRow('Registration')], registrationAnswer: [{ ...exportRow('RegistrationAnswer'), value: sealed }],
    volunteerProfile: [{ ...exportRow('VolunteerProfile'), waiverAcceptances: [{ id: 'waiver' }] }],
    volunteerWaiverAcceptance: [{ id: 'waiver', typedName: 'private signature', textSnapshot: 'private legal text' }],
  });
  const result = await run(state);
  expect(result.bundle.models.RegistrationAnswer[0].value).toBe('subject answer');
  expect(result.json).not.toContain(JSON.stringify(sealed));
  expect(result.json).not.toContain('private signature');
  expect(result.bundle.volunteerWaiverAcceptances).toEqual([]);
  expect(result.bundle.knownLimits.notes.join(' ')).toContain('VolunteerWaiverAcceptance');
});

it('preserves subject-authored third-party text and explains the boundary in the artifact', async () => {
  const text = `I spoke to Bob Brown at ${foreign}`;
  const result = await run(database({ registration: [{ ...exportRow('Registration'), organization: text }] }));
  expect(result.bundle.models.Registration[0].organization).toBe(text);
  expect(result.bundle.knownLimits.notes.join(' ')).toContain('name-only');
  expect(result.bundle.knownLimits.notes.join(' ')).toContain('Phone-only');
  expect(result.bundle.knownLimits.notes.join(' ')).toContain('row-1');
});

it('restricts pre-transfer answers and keeps repeat exports stable without rewriting historical rows', async () => {
  const state = database({ registration: [{ ...exportRow('Registration'), transferredAt: date }],
    registrationAnswer: [exportRow('RegistrationAnswer')],
    dataSubjectRequest: [{ id: 'old', subjectEmail: email, notes: 'historical personal text', status: 'COMPLETED', type: 'EXPORT' }],
  });
  const old = structuredClone(state.rows('dataSubjectRequest')[0]);
  const first = await run(state), second = await run(state);
  expect(first.bundle.models).toEqual(second.bundle.models);
  expect(first.requestId).not.toBe(second.requestId);
  expect(JSON.stringify(first.bundle.models.RegistrationAnswer)).not.toContain("Ada's text");
  expect(state.rows('dataSubjectRequest')[0]).toEqual(old);
});

it.each(['provider', 'audit', 'snapshot', 'decryption', 'serialization', 'failure-write'])('fails closed without an artifact on %s failure', async failure => {
  const state = database();
  if (failure === 'provider') vi.mocked(findUserIdsWithVerifiedEmail).mockRejectedValue(new Error(foreign));
  if (failure === 'audit') { state.control.failWrite = 'auditLog'; state.control.failMethod = 'create'; }
  if (failure === 'snapshot' || failure === 'failure-write') state.control.onAttempt = () => { throw new Error(foreign); };
  if (failure === 'failure-write') { state.control.failWrite = 'dataSubjectRequest'; state.control.failMethod = 'updateMany'; }
  if (failure === 'decryption') {
    state.rows('registration').push(exportRow('Registration'));
    state.rows('registrationAnswer').push({ ...exportRow('RegistrationAnswer'), value: { sealed: 'enc:v1:row:invalid' } });
  }
  const stringify = JSON.stringify;
  const spy = failure === 'serialization' ? vi.spyOn(JSON, 'stringify').mockImplementation((value, ...rest) => {
    if (value?.formatVersion === 2 && value?.models) throw new Error(foreign);
    return stringify(value, ...rest);
  }) : undefined;
  try { await expect(run(state)).rejects.toThrow(/^EXPORT_FAILED$/); } finally { spy?.mockRestore(); }
  expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: failure === 'failure-write' ? 'PROCESSING' : 'FAILED', notes: failure === 'failure-write' ? 'Export in progress' : 'EXPORT_FAILED' });
  expect(state.rows('auditLog')).toEqual([]);
  expect(JSON.stringify(state.rows('dataSubjectRequest'))).not.toContain(foreign);
});

it('does not overwrite a watchdog terminal state or issue a successful receipt', async () => {
  const state = database();
  state.control.onAttempt = attempt => { if (attempt === 2) Object.assign(state.rows('dataSubjectRequest')[0], { status: 'FAILED', notes: 'ERR_JOB_004' }); };
  await expect(run(state)).rejects.toThrow(/^EXPORT_FAILED$/);
  expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: 'FAILED', notes: 'ERR_JOB_004' });
  expect(state.rows('auditLog')).toEqual([]);
});

it('missing key writes nothing and an empty collection completes with all model sections', async () => {
  const state = database();
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  await expect(run(state)).rejects.toThrow();
  expect(state.calls).toEqual([]);
  vi.unstubAllEnvs();
  const result = await run(state);
  expect(result.alreadyEmpty).toBe(true);
  expect(Object.keys(result.bundle.models)).toHaveLength(52);
});

it('pins every export-specific known-limit message in the returned artifact', async () => {
  const result = await run(database());
  expect(result.bundle.knownLimits.notes.slice(1)).toEqual([
  'JSON contains the complete projected model sections; CSV contains registrations only. CSV prefixes an apostrophe before cells starting with =, +, -, @, their full-width variants, tab, carriage return or line feed, or spaces, tabs, carriage returns or line feeds followed by a formula initiator; this does not alter JSON values. Registration answers are in models.RegistrationAnswer. Row ids such as row-1 are export-local handles scoped to each model, not database ids. The compatibility subjectClerkUserIds array and CSV account/event columns are empty. VolunteerWaiverAcceptance signed contents are excluded; the compatibility array is empty.',
  'Subject-authored fields may contain third-party details supplied by the subject, including name-only mentions tracked in #421. Phone-only rows are excluded before dependent discovery, even when a caller supplies verified phones. Pre-transfer children (including equal timestamps) and unverifiable parent histories restrict authored content. Transfer timestamps use the app clock and creation timestamps use the database clock; an explicit post-transfer marker is pending #498.',
  'Export leaves source rows and historical requests unchanged. New keyed request and audit rows record processing and completion; an unavailable failure write leaves processing for watchdog retirement. Export failure returns no artifact.',
  'The export describes one RepeatableRead snapshot with a 60-second transaction timeout. Later writes require another export. Discovery and hydration reuse the catalog readers; the 5,000-row limit is checked during discovery and before hydration. Old application workers must be drained before relying on this contract.',
  'The Clerk account and third-party processor copies are outside this database export. Only the requested email and its provider-verified account can identify the subject in this export; phone-only rows are not included in an export requested by email. Names, undisclosed alternate contacts, case membership and staff provenance do not expand discovery. SessionSpeaker without verified account linkage is not selected by name.',
  'Email lookups assume canonical storage; padded email and database Unicode collation can limit discovery. Email-list selectors use exact normalized has matching. Unicode-only receipt lookup scans only allowlisted process receipts; ordinary logs require an exact subject actor. Keyed-only historical receipts are not newly scanned. Phone values do not establish export ownership or authorize dependent enrichment or links. Export preserves discovered row counts, JSON array lengths and verbatim JSON object structure; non-verbatim JSON objects are re-expressed as { entries: [{ key, value }] } with projected keys and values, and erased values cannot be recovered.',
]);
});

it('validates export receipt metadata and keeps canonical historical receipts stable', async () => {
  const { canonicalReceiptDelta, processReceipt } = await import('@/lib/data-subject-rights/receipts');
  const { serializeSubjectExport } = await import('@/lib/data-subject-rights/export-serialize');
  const state = database();
  const result = await run(state);
  const audit = state.rows('auditLog')[0];
  expect(canonicalReceiptDelta('AuditLog', audit, { subjectEmail: email, requestIds: [result.requestId] })).toEqual({});
  const receipt = audit.diff as Record<string, unknown>;
  const evidence = { ...receipt };
  delete evidence.subjectKey;
  for (const mutation of [
    { formatVersion: 3 }, { completedAt: foreign }, { modelCounts: { ...receipt.modelCounts as object, UnknownModel: 1 } },
    { modelCounts: {} }, { modelCounts: { ...receipt.modelCounts as object, Registration: -1 } }, { status: 'FAILED' },
  ]) expect(() => processReceipt({ ...evidence, ...mutation, subjectEmail: email } as never)).toThrow();
  for (const models of [{ ...result.bundle.models, UnknownModel: [] }, { ...result.bundle.models, Registration: null }]) {
    expect(() => serializeSubjectExport(email, { models, rowCount: 0 } as never)).toThrow();
  }
  expect(() => serializeSubjectExport(email, { models: result.bundle.models, rowCount: 1 })).toThrow();
});

it('lists every catalog exclusion and owned-column exception without exporting whole linked rows', async () => {
  const { PII_EXEMPTIONS, PERSON_REFERENCE_EXEMPTIONS } = await import('@/lib/data-subject-rights/inventory');
  const { COVERAGE_MODELS } = await import('@/lib/data-subject-rights/coverage-models');
  const { EXPORT_POLICIES } = await import('@/lib/data-subject-rights/export-fields');
  const result = await run(database());
  const limits = result.bundle.knownLimits;
  const config = COVERAGE_MODELS.filter(policy => policy.ownership === 'config');
  expect(Object.keys(limits.exclusions).sort()).toEqual([...new Set([...Object.keys(PII_EXEMPTIONS), ...config.map(policy => policy.model)])].sort());
  for (const [model, reason] of Object.entries(PII_EXEMPTIONS)) expect(limits.exclusions[model]).toEqual({ reason, exportedFields: EXPORT_POLICIES.find(policy => policy.model === model)?.exportFields ?? [] });
  for (const policy of config) expect(limits.exclusions[policy.model]).toEqual({ reason: 'CONFIG: shared configuration is excluded from subject export.', exportedFields: [] });
  expect(limits.retainedReferenceColumns).toEqual(PERSON_REFERENCE_EXEMPTIONS);
  expect(limits.exclusions.DirectoryConnection.exportedFields).toEqual(['source', 'createdAt']);
  expect(limits.exclusions.MessageBlock.exportedFields).toEqual(['createdAt']);
  expect(limits.exclusions.Session.exportedFields).toHaveLength(7);
});


it('documents and preserves row counts, array lengths and verbatim objects while re-expressing strict objects', async () => {
  const value = { choices: [email, { note: 'subject answer' }], cleared: null };
  const result = await run(database({
    registration: [exportRow('Registration')],
    registrationAnswer: [{ ...exportRow('RegistrationAnswer'), value }],
    bugReport: [{ ...exportRow('BugReport'), pageContext: { choices: [email, { note: foreign }], cleared: null } },
      { ...exportRow('BugReport'), id: 'second', pageContext: [] }],
  }));
  expect(result.bundle.knownLimits.notes.join(' ')).toContain('Export preserves discovered row counts, JSON array lengths and verbatim JSON object structure; non-verbatim JSON objects are re-expressed as { entries: [{ key, value }] } with projected keys and values, and erased values cannot be recovered.');
  expect(result.bundle.models.Registration).toHaveLength(1);
  expect(result.bundle.models.RegistrationAnswer).toHaveLength(1);
  expect(result.bundle.models.BugReport).toHaveLength(2);
  expect(Object.values(result.bundle.models).reduce((count, rows) => count + rows.length, 0)).toBe(4);
  expect(result.bundle.models.RegistrationAnswer[0].value).toEqual(value);
  expect(result.bundle.models.BugReport.map(row => row.pageContext)).toEqual([[], { entries: [
    { key: '_redacted_1', value: [email, { entries: [{ key: '_redacted_1', value: '[redacted]' }] }] },
    { key: '_redacted_2', value: '[redacted]' },
  ] }]);
  expect(JSON.parse(result.json).models).toEqual(result.bundle.models);
});

it('documents that email exports exclude phone-only rows even when a matching phone is stored on an owned row', async () => {
  const { collectSubjectExport } = await import('@/lib/data-subject-rights/export-read');
  const phone = '4156283471';
  const state = database({
    registration: [exportRow('Registration'), { ...exportRow('Registration', true), phone }],
    scholarshipApplication: [{ ...exportRow('ScholarshipApplication', true), phone }],
  });
  const result = await run(state);
  expect(result.bundle.knownLimits.notes.join(' ')).toContain('Only the requested email and its provider-verified account can identify the subject in this export; phone-only rows are not included in an export requested by email.');
  expect(result.bundle.models.Registration).toEqual([expect.objectContaining({ email })]);
  expect(result.bundle.models.ScholarshipApplication).toEqual([]);
  // Even explicit phone evidence cannot include phone-only neighbours or their dependents.
  const withVerifiedPhone = await collectSubjectExport(state.db, { subjectEmail: email, verifiedPhones: [phone] });
  expect(withVerifiedPhone.models.Registration).toEqual([expect.objectContaining({ id: 'row-1', email, phone })]);
  expect(JSON.stringify(withVerifiedPhone.models)).not.toContain(foreign);
  expect(withVerifiedPhone.models.ScholarshipApplication).toEqual([]);
});

it('pins the updated catalog explanations for export text and historical bookkeeping', async () => {
  const { KNOWN_LIMITS } = await import('@/lib/data-subject-rights/inventory');
  expect(KNOWN_LIMITS).toContain('A name is not an identifier. Discovery and erasure do not select a row from a name, and erasure does not replace a name inside free text or JSON. Shared-payload export keeps exact subject identifiers and validated ISO timestamps under date keys; context keys do not authorize arbitrary values. Other payload leaves are masked. Subject-authored text can retain third-party details, including name-only mentions tracked in https://github.com/The-AIE/Conference-OS/issues/421.');
  expect(KNOWN_LIMITS).toContain('Export does not rewrite historical ledger rows. Erasure performs its separately verified ledger cleanup; keyed export requests and audit receipts describe only the current invocation.');
});

it('attaches the created ledger ID to a sanitized export failure', async () => {
  const state = database();
  vi.mocked(findUserIdsWithVerifiedEmail).mockRejectedValueOnce(new Error('bob@example.test private provider error'));
  const error = await run(state).catch(error => error);
  expect(error.message).toBe('EXPORT_FAILED');
  expect(error.requestId).toBe(state.rows('dataSubjectRequest')[0].id);
  expect(state.rows('dataSubjectRequest')[0].status).toBe('FAILED');
  expect(JSON.stringify(error)).not.toContain('bob@example.test');
  expect(error.cause).toBeUndefined();
});


it('exports row-bound answers only under their persisted registration and question (#534)', async () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const [answer] = toRegistrationAnswerCreateRows('subject', [{ questionId: 'diet', value: 'subject answer' }], [{ id: 'diet', label: 'Dietary needs' }]);
  const row = { ...exportRow('RegistrationAnswer'), ...answer };
  const result = await run(database({ registration: [exportRow('Registration')], registrationAnswer: [row] }));
  expect(result.bundle.models.RegistrationAnswer[0].value).toBe('subject answer');
  await expect(run(database({ registration: [exportRow('Registration')], registrationAnswer: [{ ...row, questionId: 'other' }] }))).rejects.toThrow();
});


it('preserves plaintext local-development answer values in exports (#534)', async () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', '');
  const [answer] = toRegistrationAnswerCreateRows('subject', [{ questionId: 'diet', value: 'subject answer' }], [{ id: 'diet', label: 'Dietary needs' }]);
  const result = await run(database({ registration: [exportRow('Registration')], registrationAnswer: [{ ...exportRow('RegistrationAnswer'), ...answer }] }));
  expect(result.bundle.models.RegistrationAnswer[0].value).toBe('subject answer');
});
