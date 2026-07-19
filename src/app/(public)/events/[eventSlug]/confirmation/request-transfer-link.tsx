'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { requestTicketTransferLink } from '../register/transfer/actions';

interface RequestTransferLinkProps {
  eventSlug: string;
  registrationId: string;
  cutoffLabel: string;
}

export default function RequestTransferLink({
  eventSlug,
  registrationId,
  cutoffLabel,
}: RequestTransferLinkProps) {
  const [isSending, setIsSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function requestLink() {
    if (isSending) return;
    setIsSending(true);
    setMessage(null);
    setError(null);
    const result = await requestTicketTransferLink({ eventSlug, registrationId });
    setIsSending(false);
    if (result.error) setError(result.error);
    else setMessage(result.data?.message || 'Check your email for a secure link.');
  }

  return (
    <div className="mt-8 rounded-lg border border-nebula-200 bg-nebula-50 p-5 text-left">
      <h2 className="font-semibold text-gray-950">Can&apos;t attend?</h2>
      <p className="mt-1 text-sm text-gray-600">
        Transfer this ticket to another attendee before {cutoffLabel}. We&apos;ll
        email a secure, single-use link to the current attendee address.
      </p>
      <button
        type="button"
        onClick={requestLink}
        disabled={isSending}
        className="mt-4 inline-flex items-center gap-2 rounded-lg border border-nebula-300 bg-white px-4 py-2 text-sm font-semibold text-nebula-800 hover:bg-nebula-100 disabled:opacity-60"
      >
        {isSending ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Send className="h-4 w-4" />
        )}
        {isSending ? 'Sending…' : 'Email my transfer link'}
      </button>
      {message && <p className="mt-3 text-sm text-green-800" role="status">{message}</p>}
      {error && <p className="mt-3 text-sm text-red-800" role="alert">{error}</p>}
    </div>
  );
}
