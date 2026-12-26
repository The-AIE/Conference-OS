/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import type { SpeakerSubmission } from '@/lib/speaker-submissions';

export function statusLabel(status: string): string {
  return status
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function SubmissionList({ submissions }: { submissions: SpeakerSubmission[] }) {
  if (!submissions.length) {
    return <p className="mt-6 text-sm text-gray-600">No submissions found for this account.</p>;
  }

  return (
    <ul aria-label="Your submissions" className="mt-6 divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
      {submissions.map(submission => (
        <li key={submission.id} className="p-5 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-gray-600">{submission.eventName}</p>
            <span className="rounded-md bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700">
              {statusLabel(submission.status)}
            </span>
          </div>
          <h2 className="mt-1 text-lg font-semibold text-gray-900">{submission.talkTitle}</h2>
          {submission.editBlockReason ? (
            <p className="mt-2 text-sm text-gray-600">
              <span className="font-medium text-gray-800">Read-only</span> · {submission.editBlockReason}
            </p>
          ) : (
            <Link
              href={`/speaker/submissions/${encodeURIComponent(submission.id)}/edit`}
              className="mt-2 inline-block py-1 text-sm font-semibold text-[#0055FF] underline underline-offset-2"
            >
              Edit proposal<span className="sr-only"> for {submission.talkTitle}</span>
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
