'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { eraseDataSubjectAction, exportDataSubjectAction } from './actions';
import { erasureSuccessToast } from './erasure-toast';

export type DataSubjectRequestRow = {
  id: string;
  type: string;
  subjectEmail: string;
  status: string;
  requestedByClerkId: string | null;
  notes: string | null;
  requestedAt: string;
  completedAt: string | null;
};

type Props = {
  requests: DataSubjectRequestRow[];
};

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function statusClass(status: string): string {
  switch (status) {
    case 'COMPLETED':
      return 'bg-emerald-900/50 text-emerald-300 border-emerald-700/60';
    case 'FAILED':
      return 'bg-red-900/40 text-red-300 border-red-700/60';
    case 'PROCESSING':
      return 'bg-amber-900/40 text-amber-200 border-amber-700/60';
    default:
      return 'bg-gray-800 text-gray-300 border-gray-600';
  }
}

export function DataRequestsClient({ requests }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [exportEmail, setExportEmail] = useState('');
  const [eraseEmail, setEraseEmail] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');

  const expectedConfirm = useMemo(
    () => `ERASE ${eraseEmail.trim().toLowerCase()}`,
    [eraseEmail]
  );

  const runExport = () => {
    const email = exportEmail.trim();
    if (!email) {
      toast.error('Enter a subject email to export.');
      return;
    }
    startTransition(async () => {
      const result = await exportDataSubjectAction(email);
      if (!result.success) {
        toast.error(result.error);
        router.refresh();
        return;
      }
      downloadText(
        `${result.filenameBase}.json`,
        result.json,
        'application/json'
      );
      downloadText(`${result.filenameBase}.csv`, result.csv, 'text/csv');
      toast.success(
        result.alreadyEmpty
          ? 'Export completed (no matching records). JSON + CSV downloaded.'
          : 'Export completed. JSON + CSV downloaded.'
      );
      router.refresh();
    });
  };

  const openEraseConfirm = () => {
    const email = eraseEmail.trim();
    if (!email) {
      toast.error('Enter a subject email to erase.');
      return;
    }
    setConfirmPhrase('');
    setConfirmOpen(true);
  };

  const runErase = () => {
    const email = eraseEmail.trim();
    startTransition(async () => {
      const result = await eraseDataSubjectAction(email, confirmPhrase);
      if (!result.success) {
        toast.error(result.error);
        router.refresh();
        return;
      }
      setConfirmOpen(false);
      setConfirmPhrase('');
      toast.success(erasureSuccessToast(result));
      router.refresh();
    });
  };

  return (
    <div className="space-y-10">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          Compliance
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">
          Data-subject requests
        </h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          GDPR/CCPA export and erase/anonymize for a person identified by email.
          Erasure redacts PII in place and keeps rows for financial integrity.
          Exports apply catalog ownership and field policies. Subject-authored content may contain third-party details; review the artifact and its known limits before sharing.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section
          aria-labelledby="export-heading"
          className="rounded-lg border border-gray-700 bg-gray-900/50 p-5"
        >
          <h2 id="export-heading" className="text-lg font-semibold text-white">
            Export (access request)
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            Download the catalog-projected JSON artifact and a registrations-only CSV. JSON includes model sections, exclusions and known limits.
          </p>
          <label className="mt-4 block text-sm text-gray-300" htmlFor="export-email">
            Subject email
          </label>
          <input
            id="export-email"
            type="email"
            autoComplete="off"
            value={exportEmail}
            onChange={(e) => setExportEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="attendee@example.com"
            disabled={pending}
          />
          <button
            type="button"
            onClick={runExport}
            disabled={pending}
            className="mt-4 inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {pending ? 'Working…' : 'Export JSON + CSV'}
          </button>
        </section>

        <section
          aria-labelledby="erase-heading"
          className="rounded-lg border border-red-900/50 bg-gray-900/50 p-5"
        >
          <h2 id="erase-heading" className="text-lg font-semibold text-white">
            Erase / anonymize
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            Irreversible. Replaces names with &quot;Redacted&quot;, replaces email with a
            non-reversible{' '}
            <code className="text-xs text-gray-300">erased+…@erased.invalid</code>{' '}
            address, clears phone and verify tokens. Does not delete financial
            rows.
          </p>
          <label className="mt-4 block text-sm text-gray-300" htmlFor="erase-email">
            Subject email
          </label>
          <input
            id="erase-email"
            type="email"
            autoComplete="off"
            value={eraseEmail}
            onChange={(e) => setEraseEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white placeholder:text-gray-500 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
            placeholder="attendee@example.com"
            disabled={pending}
          />
          <button
            type="button"
            onClick={openEraseConfirm}
            disabled={pending}
            className="mt-4 inline-flex items-center rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50"
          >
            Start erasure…
          </button>
        </section>
      </div>

      {confirmOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="erase-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-red-800 bg-gray-900 p-6 shadow-xl">
            <h3
              id="erase-confirm-title"
              className="text-lg font-semibold text-white"
            >
              Confirm irreversible erasure
            </h3>
            <p className="mt-2 text-sm text-gray-300">
              This permanently anonymizes PII for{' '}
              <strong className="text-white">{eraseEmail.trim()}</strong>. Type{' '}
              <code className="rounded bg-gray-800 px-1 text-red-300">
                {expectedConfirm}
              </code>{' '}
              to continue.
            </p>
            <label className="mt-4 block text-sm text-gray-300" htmlFor="confirm-phrase">
              Confirmation phrase
            </label>
            <input
              id="confirm-phrase"
              type="text"
              autoComplete="off"
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
              disabled={pending}
            />
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  setConfirmOpen(false);
                  setConfirmPhrase('');
                }}
                disabled={pending}
                className="rounded-md border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:bg-gray-800 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={runErase}
                disabled={
                  pending ||
                  confirmPhrase.trim().toLowerCase() !==
                    expectedConfirm.toLowerCase()
                }
                className="rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50"
              >
                {pending ? 'Erasing…' : 'Erase permanently'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <section aria-labelledby="ledger-heading">
        <h2
          id="ledger-heading"
          className="mb-3 text-lg font-semibold text-white"
        >
          Request ledger
        </h2>
        {requests.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-700 bg-gray-900/40 px-4 py-8 text-center text-sm text-gray-500">
            No data-subject requests yet.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full divide-y divide-gray-700 text-left text-sm">
              <thead className="bg-gray-900/80 text-xs uppercase tracking-wide text-gray-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Request ID</th>
                  <th className="px-4 py-3 font-medium">Requested</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Subject</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Completed</th>
                  <th className="px-4 py-3 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800 bg-gray-950/40 text-gray-200">
                {requests.map((row) => (
                  <tr key={row.id}>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">{row.id}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-400">
                      {format(new Date(row.requestedAt), 'yyyy-MM-dd HH:mm')}
                    </td>
                    <td className="px-4 py-3 font-medium">{row.type}</td>
                    <td className="px-4 py-3">{row.subjectEmail}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${statusClass(row.status)}`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-400">
                      {row.completedAt
                        ? format(new Date(row.completedAt), 'yyyy-MM-dd HH:mm')
                        : '—'}
                    </td>
                    <td className="max-w-xs truncate px-4 py-3 text-gray-400">
                      {row.notes ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
