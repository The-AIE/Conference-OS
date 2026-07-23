'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SignInButton } from '@clerk/nextjs';
import { Users } from 'lucide-react';
import { formatSignupSummary, remainingSpots } from '@/lib/session-signups';
import { cancelSessionSignup, signUpForSession } from './actions';

// NEXT_PUBLIC_* is inlined at build time — never mount SignInButton without
// a ClerkProvider ancestor (CI / local without keys would 500 the page).
const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder'),
);

export interface SessionSignupView {
  capacity: number;
  signedUpCount: number;
  waitlistedCount: number;
  /** Active signup for the current visitor, if any. */
  mySignup: {
    id: string;
    status: 'SIGNED_UP' | 'WAITLISTED';
    waitlistPosition: number | null;
  } | null;
  defaultName: string;
  defaultEmail: string;
  /** Signed-in Clerk user required to reserve. */
  isSignedIn: boolean;
  enforceOnePerTimeslot: boolean;
}

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500';

export default function SessionSignupForm({
  eventSlug,
  sessionId,
  sessionTitle,
  view,
}: {
  eventSlug: string;
  sessionId: string;
  sessionTitle: string;
  view: SessionSignupView;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [name, setName] = useState(view.defaultName);
  const [email, setEmail] = useState(view.defaultEmail);

  const remaining = remainingSpots(view.signedUpCount, view.capacity);
  const summary = formatSignupSummary(
    view.signedUpCount,
    view.waitlistedCount,
    view.capacity
  );
  const isFull = remaining === 0;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await signUpForSession(eventSlug, {
        sessionId,
        name,
        email,
      });
      if (!result.success) {
        setError(result.error || 'Sign-up failed');
        return;
      }
      if (result.status === 'WAITLISTED') {
        setSuccess(
          `You're on the waitlist for "${sessionTitle}". We'll move you up if a seat opens.`
        );
      } else {
        setSuccess(`You're signed up for "${sessionTitle}". See you there!`);
      }
      router.refresh();
    });
  };

  const onCancel = () => {
    if (!view.mySignup) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await cancelSessionSignup(eventSlug, view.mySignup!.id);
      if (!result.success) {
        setError(result.error || 'Could not cancel');
        return;
      }
      setSuccess('Your sign-up was cancelled.');
      router.refresh();
    });
  };

  return (
    <section
      data-testid="session-signup"
      aria-labelledby="session-signup-heading"
      className="mt-8 rounded-xl border border-gray-200 bg-gray-50 p-5 sm:p-6"
    >
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-white p-2 shadow-sm ring-1 ring-gray-200">
          <Users className="h-5 w-5 text-nebula-600" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id="session-signup-heading"
            className="text-lg font-semibold text-gray-900"
          >
            Sign up for this session
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            Limited seats — reserve yours or join the waitlist if it&apos;s full.
            {view.enforceOnePerTimeslot ? (
              <span className="block mt-1">
                One reservation per overlapping time slot is enforced for this
                session.
              </span>
            ) : null}
          </p>
          <p className="mt-2 text-sm font-medium text-gray-800">
            {summary}
            {remaining != null && remaining > 0 && (
              <span className="ml-2 text-nebula-700">
                · {remaining} spot{remaining === 1 ? '' : 's'} left
              </span>
            )}
            {isFull && (
              <span className="ml-2 text-amber-700">· Full — join the waitlist</span>
            )}
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {error}
        </div>
      )}
      {success && (
        <div
          role="status"
          className="mt-4 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800"
        >
          {success}
        </div>
      )}

      {!view.isSignedIn ? (
        <div className="mt-5 space-y-3">
          <p className="text-sm text-gray-700">
            Sign in to reserve a seat. We use your account so we can promote
            you from the waitlist if a spot opens.
          </p>
          {isClerkConfigured ? (
            <SignInButton mode="modal">
              <button
                type="button"
                className="inline-flex items-center rounded-lg bg-nebula-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700"
              >
                Sign in to reserve
              </button>
            </SignInButton>
          ) : (
            <Link
              href="/sign-in"
              className="inline-flex items-center rounded-lg bg-nebula-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700"
            >
              Sign in to reserve
            </Link>
          )}
        </div>
      ) : view.mySignup ? (
        <div className="mt-5 space-y-3">
          <div className="rounded-md border border-nebula-200 bg-white px-4 py-3 text-sm text-gray-800">
            {view.mySignup.status === 'SIGNED_UP' ? (
              <p>You have a confirmed seat for this session.</p>
            ) : (
              <p>
                You are on the waitlist
                {view.mySignup.waitlistPosition != null
                  ? ` (position #${view.mySignup.waitlistPosition})`
                  : ''}
                .
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={isPending}
            onClick={onCancel}
            className="inline-flex items-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPending ? 'Cancelling…' : 'Cancel my sign-up'}
          </button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="session-signup-name"
                className="text-sm font-medium text-gray-700"
              >
                Name
              </label>
              <input
                id="session-signup-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={fieldClass}
              />
            </div>
            <div>
              <label
                htmlFor="session-signup-email"
                className="text-sm font-medium text-gray-700"
              >
                Email
              </label>
              <input
                id="session-signup-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={fieldClass}
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={isPending}
            className="inline-flex items-center rounded-lg bg-nebula-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPending
              ? 'Submitting…'
              : isFull
                ? 'Join the waitlist'
                : 'Sign up for this session'}
          </button>
        </form>
      )}
    </section>
  );
}
