'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  addMediaResourceFile,
  deleteMediaResourceFile,
  setMediaResourceFilePublished,
  updatePressKitBoilerplate,
} from './kit-actions';
import {
  MEDIA_RESOURCE_FILE_KINDS,
  mediaResourceFileKindLabel,
  type MediaResourceFileKind,
} from '@/lib/media-resources';
import { ErrorBanner, StatusBanner } from '@/components/organizer';

export type MediaKitFileRow = {
  id: string;
  url: string;
  filename: string;
  kind: string;
  isPublished: boolean;
  uploadedAt: Date | string;
};

export default function MediaKitPanel({
  eventSlug,
  boilerplate,
  files,
}: {
  eventSlug: string;
  boilerplate: string | null;
  files: MediaKitFileRow[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(boilerplate ?? '');
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');
  const [kind, setKind] = useState<MediaResourceFileKind>('press_release');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => router.refresh();

  const saveBoilerplate = async () => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await updatePressKitBoilerplate(eventSlug, draft);
      if (result.success) {
        setSuccess('Press-kit boilerplate saved.');
        refresh();
      } else {
        setError(result.error || 'Failed to save boilerplate.');
      }
    } catch {
      setError('Failed to save boilerplate.');
    } finally {
      setBusy(false);
    }
  };

  const addFile = async () => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await addMediaResourceFile(eventSlug, {
        url,
        filename,
        kind,
      });
      if (result.success) {
        setSuccess('File added to the press kit.');
        setUrl('');
        setFilename('');
        refresh();
      } else {
        setError(result.error || 'Failed to add file.');
      }
    } catch {
      setError('Failed to add file.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="mb-8 rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-800"
      aria-labelledby="press-kit-heading"
    >
      <h2
        id="press-kit-heading"
        className="text-xl font-semibold text-slate-900 dark:text-white"
      >
        Press kit
      </h2>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        Approved journalists see this boilerplate and these files on their
        tokenized resources page. Logo, speakers, dates, and venue assemble
        automatically from published event data.
      </p>

      {error ? (
        <ErrorBanner
          className="mt-4"
          message={error}
          onDismiss={() => setError(null)}
        />
      ) : null}
      {success ? (
        <StatusBanner
          className="mt-4"
          variant="success"
          message={success}
          onDismiss={() => setSuccess(null)}
        />
      ) : null}

      <div className="mt-6">
        <label
          htmlFor="press-kit-boilerplate"
          className="block text-sm font-medium text-slate-900 dark:text-white"
        >
          Boilerplate
        </label>
        <textarea
          id="press-kit-boilerplate"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={6}
          maxLength={8000}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-nebula-500 dark:border-slate-600 dark:bg-slate-700 dark:text-white"
        />
        <button
          type="button"
          onClick={saveBoilerplate}
          disabled={busy}
          className="mt-3 min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:bg-slate-400 dark:bg-slate-100 dark:text-slate-900"
        >
          Save boilerplate
        </button>
      </div>

      <div className="mt-8 border-t border-slate-200 pt-6 dark:border-slate-700">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
          Organizer files
        </h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label
              htmlFor="press-kit-file-url"
              className="block text-xs font-medium uppercase tracking-wide text-slate-500"
            >
              File URL
            </label>
            <input
              id="press-kit-file-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
            />
          </div>
          <div>
            <label
              htmlFor="press-kit-file-kind"
              className="block text-xs font-medium uppercase tracking-wide text-slate-500"
            >
              Kind
            </label>
            <select
              id="press-kit-file-kind"
              value={kind}
              onChange={(e) =>
                setKind(e.target.value as MediaResourceFileKind)
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
            >
              {MEDIA_RESOURCE_FILE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {mediaResourceFileKindLabel(k)}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="press-kit-file-name"
              className="block text-xs font-medium uppercase tracking-wide text-slate-500"
            >
              Filename
            </label>
            <input
              id="press-kit-file-name"
              type="text"
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={addFile}
              disabled={busy}
              className="min-h-11 w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-slate-400"
            >
              Add file
            </button>
          </div>
        </div>

        {files.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No files uploaded yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
            {files.map((file) => (
              <li
                key={file.id}
                className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900 dark:text-white">
                    {file.filename}
                  </p>
                  <p className="text-xs text-slate-500">
                    {mediaResourceFileKindLabel(file.kind)}
                    {file.isPublished ? '' : ' · hidden'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      const result = await setMediaResourceFilePublished(
                        eventSlug,
                        file.id,
                        !file.isPublished
                      );
                      if (!result.success) {
                        setError(result.error || 'Failed to update file.');
                      } else {
                        refresh();
                      }
                      setBusy(false);
                    }}
                    className="min-h-11 rounded-md border border-slate-300 px-3 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-100"
                  >
                    {file.isPublished ? 'Hide' : 'Publish'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      const result = await deleteMediaResourceFile(
                        eventSlug,
                        file.id
                      );
                      if (!result.success) {
                        setError(result.error || 'Failed to delete file.');
                      } else {
                        refresh();
                      }
                      setBusy(false);
                    }}
                    className="min-h-11 rounded-md border border-red-300 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
