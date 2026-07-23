'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import Link from 'next/link';
import { CheckCircle, CalendarHeart } from 'lucide-react';

interface SaveTheDateClientProps {
  eventSlug: string;
  eventName: string;
  dateLabel: string | null;
  speakHref: string;
}

export function SaveTheDateClient({
  eventSlug,
  eventName,
  dateLabel,
  speakHref,
}: SaveTheDateClientProps) {
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [alreadyRegistered, setAlreadyRegistered] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/events/${eventSlug}/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          firstName: firstName || undefined,
          website: '',
          kind: 'save_the_date',
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        message?: string;
        alreadyRegistered?: boolean;
      };
      if (!res.ok) {
        setError(data.error || 'Something went wrong');
        return;
      }
      setAlreadyRegistered(Boolean(data.alreadyRegistered));
      setDone(true);
    } catch {
      setError('Failed to submit. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-2xl border border-green-200 bg-green-50 p-8 text-center shadow-sm">
        <CheckCircle className="mx-auto mb-3 h-12 w-12 text-green-600" aria-hidden />
        <h2 className="text-xl font-bold text-green-900">
          {alreadyRegistered ? "You're already on the list" : "You're on the list!"}
        </h2>
        <p className="mt-2 text-sm text-green-800">
          We&apos;ll notify you when tickets and updates for {eventName} go live.
        </p>
        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Link
            href={`/events/${eventSlug}`}
            className="rounded-lg bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600"
          >
            Back to event
          </Link>
          <Link
            href={speakHref}
            className="rounded-lg border border-nebula-300 bg-white px-5 py-2.5 text-sm font-semibold text-nebula-700 hover:bg-nebula-50"
          >
            Interested in speaking?
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="mb-6 flex items-start gap-3">
        <div className="rounded-xl bg-nebula-100 p-3 text-nebula-700">
          <CalendarHeart className="h-6 w-6" aria-hidden />
        </div>
        <div>
          <h2 className="text-xl font-bold text-gray-900">Save the date</h2>
          <p className="mt-1 text-sm text-gray-600">
            Drop your email and we&apos;ll keep you posted on tickets, speakers,
            and community updates for {eventName}.
            {dateLabel ? ` Target window: ${dateLabel}.` : ''}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {error}
          </div>
        )}
        {/* Honeypot — hidden from humans, filled by bots */}
        <div
          style={{
            position: 'absolute',
            left: '-9999px',
            top: '-9999px',
            opacity: 0,
            height: 0,
            overflow: 'hidden',
          }}
          aria-hidden="true"
        >
          <label htmlFor="std-website">Website</label>
          <input
            type="text"
            id="std-website"
            name="website"
            tabIndex={-1}
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="std-first-name" className="mb-1 block text-sm font-medium text-gray-700">
            First name <span className="font-normal text-gray-400">(optional)</span>
          </label>
          <input
            id="std-first-name"
            type="text"
            autoComplete="given-name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
            placeholder="Alex"
          />
        </div>
        <div>
          <label htmlFor="std-email" className="mb-1 block text-sm font-medium text-gray-700">
            Email *
          </label>
          <input
            id="std-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
            placeholder="you@company.com"
          />
        </div>
        <button
          type="submit"
          disabled={isSubmitting || !email}
          className="w-full rounded-lg bg-nebula-500 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-nebula-600 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? 'Saving…' : 'Notify me'}
        </button>
        <p className="text-xs text-gray-500">
          No spam — just launch and schedule updates. Unsubscribe anytime.
        </p>
      </form>
    </div>
  );
}
