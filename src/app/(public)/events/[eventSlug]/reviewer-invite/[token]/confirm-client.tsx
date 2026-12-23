/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { claimCfpReviewerInviteAction } from '../actions';

/**
 * Consume the single-use reviewer invite only after an explicit confirmation click. A GET from an
 * email scanner or link-preview bot must not burn the token.
 */
export default function ReviewerInviteConfirmClient({
  eventSlug,
  eventName,
  token,
}: {
  eventSlug: string;
  eventName: string;
  token: string;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleConfirm() {
    setLoading(true);
    setError('');
    try {
      const result = await claimCfpReviewerInviteAction({ eventSlug, token });
      if (result.success) {
        router.push(`/events/${eventSlug}/reviewer`);
        return;
      }
      setError(result.error);
    } catch {
      setError(
        'Something went wrong accepting this invitation. Try again, or contact the event organizer.'
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-16">
      <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-3xl font-bold text-gray-950">
          You&apos;ve been invited to review for {eventName}
        </h1>
        <p className="mt-3 text-gray-600">
          Confirm below to accept this invitation and start scoring
          submissions.
        </p>
        {error && (
          <p
            className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700"
            role="alert"
          >
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={handleConfirm}
          disabled={loading}
          className="mt-8 inline-flex rounded-lg bg-nebula-600 px-6 py-3 font-semibold text-white hover:bg-nebula-700 disabled:opacity-60"
          data-testid="cfp-reviewer-confirm-invite"
        >
          {loading ? 'Confirming…' : 'Confirm & start reviewing'}
        </button>
      </div>
    </main>
  );
}
