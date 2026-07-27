/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useMemo, useState, useTransition } from 'react';
import { Upload, X, AlertCircle, CheckCircle2 } from 'lucide-react';
import {
  commitWebinarRegistrantCsvAction,
  previewWebinarRegistrantCsvAction,
  type WebinarCsvCommitResult,
  type WebinarCsvPreviewResult,
} from './csv-import-actions';
import type { WebinarCsvColumnMapping, WebinarCsvTargetField } from '@/lib/webinar-csv-import';
import { webinarCsvTargetFieldLabel } from '@/lib/webinar-csv-import';

const TARGET_OPTIONS: WebinarCsvTargetField[] = [
  'email',
  'firstName',
  'lastName',
  'organization',
  'fullName',
  'ignore',
];

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

type Props = {
  slug: string;
  virtualSessionId: string;
  sessionTitle: string;
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
};

export default function WebinarCsvImportPanel({
  slug,
  virtualSessionId,
  sessionTitle,
  open,
  onClose,
  onImported,
}: Props) {
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [mapping, setMapping] = useState<WebinarCsvColumnMapping>({});
  const [preview, setPreview] = useState<Extract<
    WebinarCsvPreviewResult,
    { success: true }
  > | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<Extract<
    WebinarCsvCommitResult,
    { success: true }
  > | null>(null);
  const [isPending, startTransition] = useTransition();

  const headers = useMemo(
    () => preview?.headers ?? Object.keys(mapping),
    [preview, mapping]
  );

  if (!open) return null;

  const reset = () => {
    setCsvText('');
    setFileName(null);
    setMapping({});
    setPreview(null);
    setError(null);
    setCommitResult(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const runPreview = (text: string, nextMapping?: WebinarCsvColumnMapping) => {
    setError(null);
    setCommitResult(null);
    startTransition(async () => {
      const result = await previewWebinarRegistrantCsvAction(
        slug,
        virtualSessionId,
        text,
        nextMapping ?? (Object.keys(mapping).length ? mapping : null)
      );
      if (!result.success) {
        setPreview(null);
        setError(result.error);
        if (result.headers && result.suggestedMapping) {
          setMapping(result.suggestedMapping);
        }
        return;
      }
      setPreview(result);
      setMapping(result.mapping);
    });
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    const text = await file.text();
    setCsvText(text);
    setMapping({});
    setPreview(null);
    runPreview(text, undefined);
  };

  const handleMappingChange = (header: string, field: WebinarCsvTargetField) => {
    const next: WebinarCsvColumnMapping = { ...mapping, [header]: field };
    // Only one header per target (except ignore).
    if (field !== 'ignore') {
      for (const [h, f] of Object.entries(next)) {
        if (h !== header && f === field) next[h] = 'ignore';
      }
    }
    setMapping(next);
    if (csvText.trim()) {
      runPreview(csvText, next);
    }
  };

  const handleCommit = () => {
    setError(null);
    startTransition(async () => {
      const result = await commitWebinarRegistrantCsvAction(
        slug,
        virtualSessionId,
        csvText,
        mapping
      );
      if (!result.success) {
        setError(result.error);
        return;
      }
      setCommitResult(result);
      onImported?.();
    });
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="webinar-csv-import-title"
        className="relative w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-lg border border-gray-700 bg-gray-800 p-6 shadow-xl"
      >
        <button
          type="button"
          onClick={handleClose}
          className="absolute right-3 top-3 rounded-lg p-2 text-gray-400 hover:bg-gray-700"
          aria-label="Close import dialog"
        >
          <X className="h-5 w-5" aria-hidden={true} />
        </button>

        <div className="mb-4 pr-10">
          <h2
            id="webinar-csv-import-title"
            className="text-xl font-bold text-white flex items-center gap-2"
          >
            <Upload className="h-5 w-5 text-blue-400" aria-hidden={true} />
            Import WebinarJam registrants
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            Session: <span className="text-gray-200">{sessionTitle}</span>
          </p>
          <p className="mt-2 text-xs text-gray-500">
            Export registrants from WebinarJam as CSV. Columns map automatically
            (Email, First Name, Last Name, Company). Unknown columns are ignored.
            Re-importing the same file is a no-op.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden={true} />
            <span>{error}</span>
          </div>
        )}

        {commitResult && (
          <div
            role="status"
            className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100 space-y-2"
          >
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-4 w-4" aria-hidden={true} />
              {commitResult.message}
            </div>
            <ul className="text-xs text-emerald-200/90 grid grid-cols-2 gap-1 sm:grid-cols-3">
              <li>New: {commitResult.stats.created}</li>
              <li>Updated: {commitResult.stats.updated}</li>
              <li>Skipped: {commitResult.stats.skipped}</li>
              <li>Malformed: {commitResult.stats.malformed}</li>
              <li>Beehiiv queued: {commitResult.stats.beehiivEnqueued}</li>
              <li>Activity rows: {commitResult.stats.activityWritten}</li>
            </ul>
            {commitResult.malformed.length > 0 && (
              <div className="mt-2 border-t border-emerald-500/20 pt-2">
                <p className="text-xs font-medium text-amber-200">
                  Malformed rows (line numbers)
                </p>
                <ul className="mt-1 max-h-28 overflow-y-auto text-xs text-amber-100/90 space-y-0.5">
                  {commitResult.malformed.map((m) => (
                    <li key={`${m.lineNumber}-${m.reason}`}>
                      Line {m.lineNumber}: {m.reason}
                      {m.rawEmail ? ` (${m.rawEmail})` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="mt-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              Done
            </button>
          </div>
        )}

        {!commitResult && (
          <>
            <div className="space-y-3 rounded-lg border border-gray-700 bg-gray-900/40 p-4">
              <label className="block text-xs text-gray-400">
                Choose CSV file
                <input
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  className="mt-1 block w-full text-sm text-gray-400 file:mr-3 file:rounded file:border-0 file:bg-gray-700 file:px-3 file:py-1.5 file:text-gray-100"
                  onChange={(e) => {
                    void handleFile(e.target.files?.[0]);
                  }}
                />
              </label>
              {fileName && (
                <p className="text-xs text-gray-500">
                  Loaded: <span className="text-gray-300">{fileName}</span>
                </p>
              )}
              <label className="block text-xs text-gray-400">
                Or paste CSV
                <textarea
                  value={csvText}
                  onChange={(e) => {
                    setCsvText(e.target.value);
                    setPreview(null);
                    setCommitResult(null);
                  }}
                  rows={5}
                  className={`${fieldClass} font-mono text-xs`}
                  placeholder={
                    'Email,First Name,Last Name,Company\nalice@example.com,Alice,Nguyen,Acme\nbob@example.com,Bob,Lee,'
                  }
                  spellCheck={false}
                />
              </label>
              <button
                type="button"
                disabled={isPending || !csvText.trim()}
                onClick={() => runPreview(csvText)}
                className="rounded-lg bg-gray-600 px-4 py-2 text-sm font-medium text-white hover:bg-gray-500 disabled:opacity-50"
              >
                {isPending ? 'Working…' : 'Preview import'}
              </button>
            </div>

            {headers.length > 0 && (
              <div className="mt-4 space-y-2">
                <h3 className="text-sm font-semibold text-white">Column mapping</h3>
                <p className="text-xs text-gray-500">
                  Adjust if WebinarJam renamed a column. Unknown columns stay on
                  Ignore.
                </p>
                <div className="overflow-x-auto rounded-lg border border-gray-700">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-900/80 text-xs uppercase tracking-wide text-gray-400">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">CSV column</th>
                        <th className="px-3 py-2 text-left font-medium">Maps to</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-700">
                      {headers.map((header) => (
                        <tr key={header}>
                          <td className="px-3 py-2 text-gray-200 font-mono text-xs">
                            {header || '(empty)'}
                          </td>
                          <td className="px-3 py-2">
                            <select
                              value={mapping[header] ?? 'ignore'}
                              onChange={(e) =>
                                handleMappingChange(
                                  header,
                                  e.target.value as WebinarCsvTargetField
                                )
                              }
                              className="w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-gray-100"
                              disabled={isPending}
                            >
                              {TARGET_OPTIONS.map((opt) => (
                                <option key={opt} value={opt}>
                                  {webinarCsvTargetFieldLabel(opt)}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {preview && (
              <div className="mt-4 space-y-3">
                <h3 className="text-sm font-semibold text-white">Preview</h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Stat label="New" value={preview.counts.new} accent="text-emerald-300" />
                  <Stat label="Updated" value={preview.counts.updated} accent="text-blue-300" />
                  <Stat label="Skipped" value={preview.counts.skipped} accent="text-gray-300" />
                  <Stat
                    label="Malformed"
                    value={preview.counts.malformed}
                    accent="text-amber-300"
                  />
                </div>

                {preview.malformed.length > 0 && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2">
                    <p className="text-xs font-medium text-amber-200">
                      Malformed rows (will not import)
                    </p>
                    <ul className="mt-1 max-h-28 overflow-y-auto text-xs text-amber-100/90 space-y-0.5">
                      {preview.malformed.map((m) => (
                        <li key={`m-${m.lineNumber}-${m.reason}`}>
                          Line {m.lineNumber}: {m.reason}
                          {m.rawEmail ? ` (${m.rawEmail})` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {preview.sample.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-gray-700">
                    <table className="min-w-full text-xs text-gray-300">
                      <thead className="bg-gray-900/80 text-gray-400">
                        <tr>
                          <th className="px-3 py-2 text-left">Line</th>
                          <th className="px-3 py-2 text-left">Action</th>
                          <th className="px-3 py-2 text-left">Email</th>
                          <th className="px-3 py-2 text-left">Name</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-700">
                        {preview.sample.map((s) => (
                          <tr key={`${s.lineNumber}-${s.email}`}>
                            <td className="px-3 py-1.5 tabular-nums">{s.lineNumber}</td>
                            <td className="px-3 py-1.5 capitalize">{s.action}</td>
                            <td className="px-3 py-1.5">{s.email}</td>
                            <td className="px-3 py-1.5">
                              {s.firstName} {s.lastName}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="button"
                    disabled={
                      isPending ||
                      (preview.counts.new === 0 &&
                        preview.counts.updated === 0 &&
                        preview.counts.malformed === 0 &&
                        preview.counts.skipped === 0)
                    }
                    onClick={handleCommit}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {isPending
                      ? 'Importing…'
                      : `Confirm import (${preview.counts.new} new, ${preview.counts.updated} update)`}
                  </button>
                  <button
                    type="button"
                    onClick={handleClose}
                    className="rounded-lg border border-gray-600 px-4 py-2 text-sm font-medium text-gray-300 hover:bg-gray-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent?: string;
}) {
  return (
    <div className="rounded-lg border border-gray-700 bg-gray-900/50 px-3 py-2">
      <p className="text-[10px] uppercase tracking-wide text-gray-500">{label}</p>
      <p className={`mt-0.5 text-xl font-semibold tabular-nums ${accent ?? 'text-white'}`}>
        {value}
      </p>
    </div>
  );
}
