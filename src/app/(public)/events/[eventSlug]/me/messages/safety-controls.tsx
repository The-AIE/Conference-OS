'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  blockPeerAction,
  reportMessageAction,
  unblockPeerAction,
} from './actions';

type SafetyControlsProps = {
  eventSlug: string;
  peerRegistrationId: string;
  peerDisplayName: string;
  initiallyBlocked: boolean;
  /** Most recent inbound message id (for report). */
  lastInboundMessageId?: string | null;
};

export function SafetyControls({
  eventSlug,
  peerRegistrationId,
  peerDisplayName,
  initiallyBlocked,
  lastInboundMessageId,
}: SafetyControlsProps) {
  const router = useRouter();
  const [blocked, setBlocked] = useState(initiallyBlocked);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [showReport, setShowReport] = useState(false);
  const [pending, startTransition] = useTransition();

  function refresh() {
    router.refresh();
  }

  function onBlockToggle() {
    setError(null);
    setInfo(null);
    startTransition(async () => {
      const result = blocked
        ? await unblockPeerAction({ eventSlug, peerRegistrationId })
        : await blockPeerAction({ eventSlug, peerRegistrationId });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setBlocked(!blocked);
      setInfo(result.message ?? (blocked ? 'Unblocked.' : 'Blocked.'));
      refresh();
    });
  }

  function onReport(e: React.FormEvent) {
    e.preventDefault();
    if (!lastInboundMessageId) {
      setError('No message to report in this conversation yet.');
      return;
    }
    setError(null);
    setInfo(null);
    startTransition(async () => {
      const result = await reportMessageAction({
        eventSlug,
        messageId: lastInboundMessageId,
        reason: reason.trim() || null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setInfo(result.message ?? 'Report submitted.');
      setReason('');
      setShowReport(false);
      refresh();
    });
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="text-sm font-semibold text-gray-900">Safety</h2>
      <p className="mt-1 text-xs text-gray-500">
        Your block list is private. Reports go to event organizers only.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onBlockToggle}
          disabled={pending}
          className={
            blocked
              ? 'inline-flex items-center rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 disabled:opacity-60'
              : 'inline-flex items-center rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-800 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-60'
          }
        >
          {pending
            ? 'Working…'
            : blocked
              ? `Unblock ${peerDisplayName}`
              : `Block ${peerDisplayName}`}
        </button>

        <button
          type="button"
          onClick={() => {
            setShowReport((v) => !v);
            setError(null);
          }}
          disabled={pending || !lastInboundMessageId}
          className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Report message
        </button>
      </div>

      {showReport ? (
        <form onSubmit={onReport} className="mt-3 space-y-2 border-t border-gray-100 pt-3">
          <label
            htmlFor="report-reason"
            className="block text-sm font-medium text-gray-800"
          >
            Why are you reporting this? (optional)
          </label>
          <textarea
            id="report-reason"
            name="reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={pending}
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500"
            placeholder="Harassment, spam, unwanted contact…"
          />
          <button
            type="submit"
            disabled={pending}
            className="inline-flex items-center rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:opacity-60"
          >
            {pending ? 'Submitting…' : 'Submit report'}
          </button>
        </form>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}
      {info ? (
        <p
          role="status"
          className="mt-3 rounded-lg border border-nebula-200 bg-nebula-50 px-3 py-2 text-sm text-nebula-900"
        >
          {info}
        </p>
      ) : null}
    </div>
  );
}
