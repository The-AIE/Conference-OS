/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState, useTransition } from 'react';
import type { CrmCollisionReviewRow } from '../actions';
import {
  acceptCrmContactCollisionAction,
  rejectCrmContactCollisionAction,
  skipCrmContactCollisionAction,
} from '../actions';

function displayName(row: {
  incomingFirstName: string | null;
  incomingLastName: string | null;
}): string {
  return (
    [row.incomingFirstName, row.incomingLastName].filter(Boolean).join(' ') ||
    '(no name)'
  );
}

export default function CollisionReviewList({
  slug,
  initialRows,
}: {
  slug: string;
  initialRows: CrmCollisionReviewRow[];
}) {
  const [rows, setRows] = useState(initialRows);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [lastMessage, setLastMessage] = useState<string | null>(null);

  const active = rows.find((r) => r.id === activeId) ?? null;

  function resolve(
    id: string,
    action: 'same' | 'different' | 'skip',
  ) {
    setError(null);
    // #1598 review round 1/3: pass back the exact snapshot the admin
    // reviewed. The server REQUIRES this and refuses the action if the
    // row's incoming payload changed (e.g. a re-run backfill/import
    // refreshed it) since this was rendered — never call it without one.
    const snapshotFingerprint = rows.find((r) => r.id === id)?.snapshotFingerprint;
    if (!snapshotFingerprint) {
      setError('Missing snapshot for this row — reload the page and try again.');
      return;
    }
    startTransition(async () => {
      const runner =
        action === 'same'
          ? acceptCrmContactCollisionAction
          : action === 'different'
            ? rejectCrmContactCollisionAction
            : skipCrmContactCollisionAction;
      const res = await runner(slug, id, snapshotFingerprint);
      if (!res.success) {
        setError(res.error ?? 'Failed');
        return;
      }
      setLastMessage(res.message ?? null);
      // Accept/reject remove the row from the open queue; skip keeps it
      // (with a refreshed status) so it is never silently dropped either.
      if (action === 'skip') {
        setRows((prev) =>
          prev.map((r) => (r.id === id ? { ...r, status: 'skipped' } : r)),
        );
      } else {
        setRows((prev) => prev.filter((r) => r.id !== id));
      }
      setActiveId(null);
    });
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-gray-700 bg-gray-950/60 p-8 text-center text-gray-400">
        No collisions waiting for review.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {lastMessage ? (
        <p role="status" className="text-sm text-green-400">
          {lastMessage}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-lg border border-gray-700">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-gray-800 text-gray-300">
            <tr>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Existing contact</th>
              <th className="px-4 py-3 font-medium">Incoming</th>
              <th className="px-4 py-3 font-medium">Source</th>
              <th className="px-4 py-3 font-medium">Flagged</th>
              <th className="px-4 py-3 font-medium" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800">
            {rows.map((row) => (
              <tr key={row.id} className="hover:bg-gray-800/60">
                <td className="px-4 py-3">
                  <span
                    className={
                      row.status === 'skipped'
                        ? 'rounded bg-gray-700 px-2 py-0.5 text-xs text-gray-200'
                        : 'rounded bg-amber-900/60 px-2 py-0.5 text-xs text-amber-200'
                    }
                  >
                    {row.status === 'skipped' ? 'Skipped' : 'Open'}
                  </span>
                </td>
                <td className="px-4 py-3 text-gray-300">
                  {[row.existingFirstName, row.existingLastName]
                    .filter(Boolean)
                    .join(' ') || '(no name on file)'}
                </td>
                <td className="px-4 py-3 text-gray-300">
                  {displayName(row)}
                  <div className="text-xs text-gray-500">
                    {row.incomingEmail}
                  </div>
                </td>
                <td className="px-4 py-3 text-gray-400">{row.source}</td>
                <td className="px-4 py-3 text-gray-400">
                  {new Date(row.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setActiveId(row.id)}
                    className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                  >
                    Review
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {active ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="collision-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-lg rounded-lg border border-gray-700 bg-gray-900 p-5 text-white">
            <div className="mb-3 flex items-start justify-between">
              <div>
                <h2 id="collision-modal-title" className="text-lg font-semibold">
                  Same email, different-looking identity
                </h2>
                <p className="text-sm text-gray-400">
                  {active.incomingEmail} — is this the same person?
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setActiveId(null)}
                className="text-gray-400 hover:text-white"
              >
                ×
              </button>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-4 rounded-md border border-gray-700 bg-gray-950/60 p-3 text-sm">
              <div>
                <p className="mb-1 font-medium text-gray-300">
                  Existing contact
                </p>
                <p>
                  {[active.existingFirstName, active.existingLastName]
                    .filter(Boolean)
                    .join(' ') || '(no name on file)'}
                </p>
              </div>
              <div>
                <p className="mb-1 font-medium text-gray-300">Incoming</p>
                <p>{displayName(active)}</p>
                {active.incomingCompanyName ? (
                  <p className="text-gray-400">{active.incomingCompanyName}</p>
                ) : null}
                {active.incomingJobTitle ? (
                  <p className="text-gray-400">{active.incomingJobTitle}</p>
                ) : null}
                {active.incomingPhone ? (
                  <p className="text-gray-400">{active.incomingPhone}</p>
                ) : null}
                {active.incomingTags.length > 0 ? (
                  <p className="mt-1 text-xs text-indigo-300">
                    Tags: {active.incomingTags.join(', ')}
                  </p>
                ) : null}
                {active.incomingRoleHints.length > 0 ? (
                  <p className="text-xs text-indigo-300">
                    Role hint: {active.incomingRoleHints.join(', ')}
                  </p>
                ) : null}
              </div>
            </div>

            <p className="mb-3 text-xs text-gray-500">
              Source: {active.source}
              {active.sourceLabel ? ` (${active.sourceLabel})` : ''}
            </p>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => resolve(active.id, 'skip')}
                className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600 disabled:opacity-50"
              >
                Skip for now
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => resolve(active.id, 'different')}
                className="rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50"
              >
                Different person
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => resolve(active.id, 'same')}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                Same person — link
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
