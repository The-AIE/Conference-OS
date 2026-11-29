/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import { exportDataSubject } from '@/lib/data-subject-rights';
import { subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import { sealRegistrationAnswerValue } from '@/lib/registration-answer-encryption';
import { database } from './erasure-pass-fixture';
import { exportRow, email, foreign, date } from '../helpers/data-subject-export-db';

const input = { subjectEmail: email, requestedByClerkId: 'user_operator' };
const run = (state: ReturnType<typeof database>) => exportDataSubject(state.db, input);
beforeEach(() => vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]));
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
    speakerComm: [{ ...exportRow('SpeakerComm'), recipientName: privateText, body: privateText }],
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
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'a'.repeat(64));
  const sealed = sealRegistrationAnswerValue('subject answer', 'Dietary restrictions');
  const state = database({ registration: [exportRow('Registration')], registrationAnswer: [{ ...exportRow('RegistrationAnswer'), value: sealed }],
    volunteerProfile: [{ ...exportRow('VolunteerProfile'), waiverAcceptances: [{ id: 'waiver' }] }],
    volunteerWaiverAcceptance: [{ id: 'waiver', typedName: 'private signature', textSnapshot: 'private legal text' }],
  });
  const result = await run(state);
  expect(result.bundle.models.RegistrationAnswer[0].value).toBe('subject answer');
  expect(result.json).not.toContain(JSON.stringify(sealed));
  expect(result.json).not.toContain('private signature');
  expect(result.bundle.volunteerWaiverAcceptances).toEqual([]);
  expect(result.bundle.knownLimits.join(' ')).toContain('VolunteerWaiverAcceptance');
});

it('preserves subject-authored third-party text and explains the boundary in the artifact', async () => {
  const text = `I spoke to Bob Brown at ${foreign}`;
  const result = await run(database({ registration: [{ ...exportRow('Registration'), organization: text }] }));
  expect(result.bundle.models.Registration[0].organization).toBe(text);
  expect(result.bundle.knownLimits.join(' ')).toContain('name-only');
  expect(result.bundle.knownLimits.join(' ')).toContain('Phone-only');
  expect(result.bundle.knownLimits.join(' ')).toContain('row-1');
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
    state.rows('registrationAnswer').push({ ...exportRow('RegistrationAnswer'), value: 'enc:v1:' + 'invalid' });
  }
  const stringify = JSON.stringify;
  const spy = failure === 'serialization' ? vi.spyOn(JSON, 'stringify').mockImplementation((value, ...rest) => {
    if (value?.formatVersion === 2 && value?.models) throw new Error(foreign);
    return stringify(value, ...rest);
  }) : undefined;
  try { await expect(run(state)).rejects.toThrow(/^EXPORT_FAILED$/); } finally { spy?.mockRestore(); }
  expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: failure === 'failure-write' ? 'PROCESSING' : 'FAILED' });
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
