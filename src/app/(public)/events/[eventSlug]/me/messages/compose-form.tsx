'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { ATTENDEE_MESSAGE_MAX_BODY } from '@/lib/attendee-messages-constants';
import { sendAttendeeMessageAction } from './actions';

type ComposeFormProps = {
  eventSlug: string;
  toRegistrationId: string;
  peerDisplayName: string;
  inReplyToId?: string | null;
  /** After success, navigate here (defaults to thread). */
  successHref?: string;
};

export function ComposeMessageForm({
  eventSlug,
  toRegistrationId,
  peerDisplayName,
  inReplyToId,
  successHref,
}: ComposeFormProps) {
  const router = useRouter();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    startTransition(async () => {
      const result = await sendAttendeeMessageAction({
        eventSlug,
        toRegistrationId,
        body,
        inReplyToId: inReplyToId ?? null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setBody('');
      if (result.message.status === 'FAILED') {
        setInfo(
          'Message saved, but notification delivery failed (email/SMS may be unconfigured or opted out). They can still see it in their inbox when they next visit.'
        );
      } else {
        setInfo('Message sent. They will be notified through the platform.');
      }
      const dest =
        successHref ??
        `/events/${eventSlug}/me/messages/${encodeURIComponent(toRegistrationId)}`;
      router.push(dest);
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="peer-message-body"
          className="block text-sm font-semibold text-gray-900"
        >
          Message to {peerDisplayName}
        </label>
        <p className="mt-1 text-sm text-gray-600">
          Delivered through ConferenceOS — your email and phone stay private,
          and so do theirs.
        </p>
        <textarea
          id="peer-message-body"
          name="body"
          required
          maxLength={ATTENDEE_MESSAGE_MAX_BODY}
          rows={5}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          disabled={pending}
          className="mt-2 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500"
          placeholder="Write a short introduction or question…"
        />
        <p className="mt-1 text-xs text-gray-500">
          {body.length} / {ATTENDEE_MESSAGE_MAX_BODY}
        </p>
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}
      {info ? (
        <p
          role="status"
          className="rounded-lg border border-nebula-200 bg-nebula-50 px-3 py-2 text-sm text-nebula-900"
        >
          {info}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending || !body.trim()}
        className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? 'Sending…' : 'Send message'}
      </button>
    </form>
  );
}
