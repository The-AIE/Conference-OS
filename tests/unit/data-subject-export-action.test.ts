/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireSiteAdmin: vi.fn(async () => 'user_operator') }));
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/data-subject-rights', async original => ({ ...await original<object>(), exportDataSubject: vi.fn() }));
import { SubjectExportError } from '@/lib/data-subject-rights/export-error';
import { exportDataSubject } from '@/lib/data-subject-rights';
import { exportDataSubject as realExport } from '@/lib/data-subject-rights/export';
import { exportDatabase, exportRow, email } from '../helpers/data-subject-export-db';
import { isFixedRequestNote, subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import { readFileSync } from 'node:fs';
import { requireSiteAdmin } from '@/lib/event-permission';
import { exportDataSubjectAction } from '@/app/(admin)/organizer/compliance/data-requests/actions';
beforeEach(() => { vi.clearAllMocks(); });
it('returns the compatible download shape with a subject-free filename', async () => {
  vi.mocked(exportDataSubject).mockResolvedValue({ requestId: 'request_1', alreadyEmpty: false, json: '{}', csv: 'header' } as never);
  expect(await exportDataSubjectAction('ada@example.test')).toEqual({ success: true, requestId: 'request_1', alreadyEmpty: false, json: '{}', csv: 'header', filenameBase: 'dsar-export' });
  expect(requireSiteAdmin).toHaveBeenCalledOnce();
});
it('pins the full generic error and returns no partial artifact', async () => {
  vi.mocked(exportDataSubject).mockRejectedValue(new Error('bob@example.test private tenant'));
  expect(await exportDataSubjectAction('ada@example.test')).toEqual({ success: false, error: 'Export failed. No artifact was returned.' });
});
it('pins validation and refuses export when authorization fails', async () => {
  expect(await exportDataSubjectAction('invalid')).toEqual({ success: false, error: 'Enter a valid email address.' });
  vi.mocked(requireSiteAdmin).mockRejectedValueOnce(new Error('private role'));
  expect(await exportDataSubjectAction('ada@example.test')).toEqual({ success: false, error: 'Export failed. No artifact was returned.' });
  expect(exportDataSubject).not.toHaveBeenCalled();
});

it.each([5000, 5001])('returns a truthful terminal export outcome for %i discovered rows', async count => {
  const state = exportDatabase({ newsletterSubscriber: Array.from({ length: count }, (_, i) => ({ ...exportRow('NewsletterSubscriber'), id: String(i).padStart(5, '0') })) });
  const before = structuredClone(state.rows('newsletterSubscriber'));
  vi.mocked(exportDataSubject).mockImplementationOnce((_db, input) => realExport(state.db, input));
  const result = await exportDataSubjectAction(email);
  const request = state.rows('dataSubjectRequest')[0];
  if (count === 5001) {
    const message = 'The export exceeded the 5,000-row limit and nothing was exported; fulfil the request with a database-side extract under the same ownership rules, or contact the maintainers.';
    expect(result).toEqual({ success: false, code: 'EXPORT_ROW_LIMIT_EXCEEDED', error: message });
    expect(readFileSync('docs/user/operations-admin-how-to.md', 'utf8')).toContain(message);
    expect(request).toEqual({ id: 'receipt0', createdAt: expect.any(Date), type: 'EXPORT', subjectEmail: subjectLedgerKey(email), status: 'FAILED', requestedByClerkId: 'user_operator', eventId: null, notes: 'EXPORT_ROW_LIMIT_EXCEEDED', activeErasureKey: null, completedAt: expect.any(Date) });
    expect(state.rows('auditLog')).toEqual([]);
    expect(isFixedRequestNote(request.notes as string)).toBe(true);
  } else {
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('Expected completed export');
    expect(JSON.parse(result.json).models.NewsletterSubscriber).toHaveLength(5000);
    expect(request).toMatchObject({ status: 'COMPLETED', notes: 'Export completed.', completedAt: expect.any(Date) });
    expect(state.rows('auditLog')[0].diff).toMatchObject({ modelCounts: { NewsletterSubscriber: 5000 } });
  }
  expect(state.rows('newsletterSubscriber')).toEqual(before);
}, 20_000);
it.each(['EXPORT_ROW_LIMIT_EXCEEDED ada@example.test', 'EXPORT_ROW_LIMIT_EXCEEDED: 5001', 'EXPORT_ROW_LIMIT_EXCEEDED\n'])('rejects subject detail appended to the fixed limit note: %j', note => {
  expect(isFixedRequestNote(note)).toBe(false);
});
it('does not mistake provider error text for a discovered row-limit failure', async () => {
  const { findUserIdsWithVerifiedEmail } = await import('@/lib/identity/provider');
  vi.mocked(findUserIdsWithVerifiedEmail).mockRejectedValueOnce(new Error('ERASURE_ROW_LIMIT_EXCEEDED'));
  const state = exportDatabase();
  vi.mocked(exportDataSubject).mockImplementationOnce((_db, input) => realExport(state.db, input));
  expect(await exportDataSubjectAction(email)).toEqual({ success: false, requestId: 'receipt0', error: 'Export failed. No artifact was returned. Request ID: receipt0.' });
  expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: 'FAILED', notes: 'EXPORT_FAILED' });
  expect(state.rows('auditLog')).toEqual([]);
});
it('returns only the opaque request ID and fixed failure copy after a ledgered failure', async () => {
  vi.mocked(exportDataSubject).mockRejectedValue(new SubjectExportError('request_1'));
  expect(await exportDataSubjectAction('ada@example.test')).toEqual({
    success: false, requestId: 'request_1', error: 'Export failed. No artifact was returned. Request ID: request_1.',
  });
});
it('omits the request ID when no ledger row exists and ignores untrusted error properties', async () => {
  for (const error of [new SubjectExportError(), Object.assign(new Error('private'), { requestId: 'bob@example.test' })]) {
    vi.mocked(exportDataSubject).mockRejectedValue(error);
    expect(await exportDataSubjectAction('ada@example.test')).toEqual({ success: false, error: 'Export failed. No artifact was returned.' });
  }
});
