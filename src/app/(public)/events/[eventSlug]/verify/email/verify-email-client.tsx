/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Loader2, MailWarning, XCircle } from 'lucide-react';
import type { VerifyOutcome } from '@/lib/registration-verify';
import { verifyEmailTokenAction } from '../actions';

type State =
  | { status: 'loading' }
  | {
      status: 'done';
      outcome: VerifyOutcome;
      message: string;
      confirmationUrl?: string;
    }
  | { status: 'error' };

const GENERIC_ERROR_MESSAGE =
  'Something went wrong confirming your email. Try opening the link again, or contact the event organizer.';

/**
 * Must stay in sync with `verifyOutcomeMessage('email', 'invalid')` in
 * `@/lib/registration-verify` — duplicated here (rather than imported) so
 * this Client Component never bundles that module's `node:crypto` import.
 * Only used for the client-detectable case (no token in the URL at all);
 * every other invalid/expired/reused case still goes through the server
 * action, which returns its own authoritative message.
 */
const NO_TOKEN_MESSAGE = 'This verification link is invalid.';

/**
 * #965 finding 1 — moves the actual verification mutation off the
 * GET-triggered page-render path (where an email security scanner or
 * link-preview bot fetching the link could mark a registration verified
 * without a human ever seeing the page) onto a client-side call made
 * after hydration, through the already-rate-limited, now BotID-protected
 * `verifyEmailTokenAction`. A plain HTTP GET (no JS execution) never
 * mutates anything; only a real browser running this component's effect
 * does.
 *
 * Deliberately imports `VerifyOutcome` as a type-only import (erased at
 * compile time) and never imports `verifyOutcomeMessage` or
 * `buildConfirmationUrl` at runtime — both pull in `node:crypto` via
 * `@/lib/registration-verify` / `@/lib/confirmation-token`, which a
 * Client Component must never bundle. The server action already returns
 * a ready-to-render `message` and (when applicable) `confirmationUrl`.
 */
export default function VerifyEmailClient({
  eventSlug,
  eventName,
  eventExists,
  token,
}: {
  eventSlug: string;
  eventName: string;
  eventExists: boolean;
  token: string | null;
}) {
  const [state, setState] = useState<State>(() =>
    token
      ? { status: 'loading' }
      : { status: 'done', outcome: 'invalid', message: NO_TOKEN_MESSAGE }
  );

  useEffect(() => {
    // A missing token is always invalid regardless of the event — no
    // need to spend a rate-limit slot or a BotID check on a request that
    // can never succeed (round-2 cross-vendor review finding).
    if (!token) return;
    let cancelled = false;
    verifyEmailTokenAction({ eventSlug, token })
      .then((result) => {
        if (!cancelled) setState({ status: 'done', ...result });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const outcome = state.status === 'done' ? state.outcome : undefined;
  const message =
    state.status === 'done'
      ? state.message
      : state.status === 'error'
        ? GENERIC_ERROR_MESSAGE
        : 'Confirming your email address…';
  const success = outcome === 'ok' || outcome === 'already_verified';
  const confirmationUrl =
    state.status === 'done' ? state.confirmationUrl : undefined;

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-nebula-50 to-rocket-50 px-4 py-12">
      <div
        className="w-full max-w-lg rounded-xl bg-white p-8 text-center shadow-lg"
        role={state.status === 'loading' ? 'status' : success ? 'status' : 'alert'}
        aria-live="polite"
      >
        <div className="mb-6 flex justify-center">
          {state.status === 'loading' ? (
            <Loader2
              className="h-14 w-14 animate-spin text-nebula-500"
              aria-hidden
            />
          ) : success ? (
            <CheckCircle2 className="h-14 w-14 text-green-600" aria-hidden />
          ) : outcome === 'expired' ? (
            <MailWarning className="h-14 w-14 text-amber-600" aria-hidden />
          ) : (
            <XCircle className="h-14 w-14 text-red-600" aria-hidden />
          )}
        </div>
        <h1 className="text-2xl font-bold text-gray-900">
          {state.status === 'loading'
            ? 'Confirming email…'
            : success
              ? 'Email verified'
              : 'Could not verify email'}
        </h1>
        <p className="mt-3 text-gray-600">{message}</p>
        <p className="mt-2 text-sm text-gray-500">{eventName}</p>

        {state.status !== 'loading' && (
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
            {confirmationUrl && (
              <Link
                href={confirmationUrl}
                className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600"
              >
                Back to confirmation
              </Link>
            )}
            {eventExists && (
              <Link
                href={`/events/${eventSlug}`}
                className="inline-flex items-center justify-center rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50"
              >
                Event page
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
