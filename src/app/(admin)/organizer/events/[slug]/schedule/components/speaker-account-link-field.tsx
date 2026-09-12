'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
 * #2001: link this session's speaker to the account behind an exact email, so
 * that person's own profile details show on public speaker pages.
 *
 * Controlled: the linked account lives in the schedule builder's session list,
 * and every successful Link or Unlink reports back through `onLinkedChange`,
 * so the status stays right after the modal is closed and reopened without
 * saving. Reporting back never touches the session form's draft (round 3).
 *
 * Link and Unlink send what the organizer saw: the saved speaker name and, for
 * Unlink, the linked account. The server rejects either when the session has
 * changed since (round 3).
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
