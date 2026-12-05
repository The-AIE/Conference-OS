'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, useState, useTransition } from 'react';
import {
  linkSessionSpeakerAccount,
  unlinkSessionSpeakerAccount,
} from '../actions';

type Outcome =
  | { ok: true; linked: boolean; clerkUserId: string | null; message: string }
  | { ok: false; error: string };

/**
 * Link by exact account email and report successful changes to the builder's controlled session
 * list without altering the form draft. Send the saved speaker name and linked account the
 * organizer reviewed so the server can reject stale link or unlink requests.
 */
export default function SpeakerAccountLinkField({
  sessionId,
  expectedSpeakerName,
  linkedAccountId,
  onLinkedChange,
}: {
  sessionId: string;
  /** The session's saved primary speaker, as shown when the modal opened. */
  expectedSpeakerName: string;
  linkedAccountId: string | null;
  onLinkedChange: (sessionId: string, clerkUserId: string | null) => void;
}) {
  const inputId = useId();
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const run = (action: () => Promise<Outcome>) =>
    startTransition(async () => {
      const result = await action();
      if (result.ok) onLinkedChange(sessionId, result.clerkUserId);
      setMessage(result.ok ? result.message : result.error);
    });

  return (
    <div className="mb-4">
      <label htmlFor={inputId} className="mb-2 block text-sm font-medium text-gray-300">
        Account email
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={inputId}
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          onKeyDown={(event) => {
            // This field sits inside the session form: Enter must not save it.
            if (event.key === 'Enter') event.preventDefault();
          }}
          className="min-w-0 flex-1 rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
          placeholder="speaker@example.com"
        />
        <button
          type="button"
          disabled={isPending || email.trim() === ''}
          onClick={() =>
            run(() => linkSessionSpeakerAccount({ sessionId, email, expectedSpeakerName }))
          }
          className="min-h-11 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          Link
        </button>
        <button
          type="button"
          disabled={isPending || !linkedAccountId}
          onClick={() => {
            if (!linkedAccountId) return;
            run(() =>
              unlinkSessionSpeakerAccount({
                sessionId,
                expectedSpeakerName,
                expectedClerkUserId: linkedAccountId,
              })
            );
          }}
          className="min-h-11 rounded-lg border border-gray-600 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
        >
          Unlink
        </button>
      </div>
      <p role="status" aria-live="polite" className="mt-2 text-sm text-gray-400">
        {message ??
          (linkedAccountId
            ? 'Linked to an account. Their profile details show on public speaker pages.'
            : 'Not linked to an account.')}
      </p>
    </div>
  );
}
