/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireSiteAdmin: vi.fn(async () => 'user_operator') }));
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/data-subject-rights', async original => ({ ...await original<object>(), exportDataSubject: vi.fn() }));
import { SubjectExportError } from '@/lib/data-subject-rights/export-error';
import { exportDataSubject } from '@/lib/data-subject-rights';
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
