'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { Download } from 'lucide-react';
import { exportSponsorLeadsAction } from './lead-export-actions';

export default function LeadExportButton({ eventSponsorId }: { eventSponsorId: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState('');
  const [count, setCount] = useState<number | null>(null);

  function download() {
    setCount(null);
    setError('');
    start(async () => {
      try {
        const file = await exportSponsorLeadsAction(eventSponsorId);
        if (!file.success) return setError(file.error);
        const url = URL.createObjectURL(new Blob([file.csv], { type: 'text/csv;charset=utf-8' }));
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = 'booth-leads.csv';
          link.click();
          setCount(file.count);
        } finally {
          // Let the browser start the download before releasing the blob.
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      } catch {
        setError('The download could not start. Please try again.');
      }
    });
  }

  return (
    <div className="mt-4 rounded-lg bg-blue-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-md text-sm text-gray-700">
          Download eligible booth contacts from all pages. Badge scans follow current sharing choices.
          The CSV excludes CRM enrichment.
        </p>
        <button type="button" disabled={pending} onClick={download}
          className="inline-flex items-center gap-2 rounded-md bg-[#0055FF] px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
          <Download size={16} aria-hidden="true" />
          {pending ? 'Preparing CSV…' : 'Download leads CSV'}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      {count !== null && (
        <p role="status" className="mt-2 text-sm font-medium text-blue-900">
          {count === 0 ? 'No eligible leads. The file contains column headings only.'
            : 'Download started for ' + count + (count === 1 ? ' lead.' : ' leads.')}
        </p>
      )}
    </div>
  );
}
