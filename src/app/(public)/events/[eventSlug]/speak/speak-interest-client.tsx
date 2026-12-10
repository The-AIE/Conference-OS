'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { CfpPublicPresentation } from '@/lib/cfp-public-copy';
import { useState } from 'react';
import Link from 'next/link';
import { CheckCircle, Mic2 } from 'lucide-react';

interface SpeakInterestClientProps {
  eventSlug: string;
  eventName: string;
  presentation: CfpPublicPresentation;
  cfpHref: string;
}

export function SpeakInterestClient({
  eventSlug,
  eventName,
  presentation,
  cfpHref,
}: SpeakInterestClientProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [topic, setTopic] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [alreadyRegistered, setAlreadyRegistered] = useState(false);

  if (presentation.featureOff) return null;
  const { copy } = presentation;

  if (copy.state === 'open') {
    return (
      <div className="rounded-2xl border border-nebula-200 bg-nebula-50 p-6 text-center sm:p-8" data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
        <Mic2 className="mx-auto mb-3 h-10 w-10 text-nebula-600" aria-hidden />
        <h2 className="text-xl font-bold text-gray-900">{copy.heading}</h2>
        <p className="mt-2 text-sm text-gray-600">
          {copy.body}
        </p>
        <Link
          href={cfpHref}
          className="mt-6 inline-flex rounded-lg bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600"
        >
          Submit a talk proposal
        </Link>
      </div>
    );
  }

  if (!copy.showInterestList) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6 text-center sm:p-8" data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
        <h2 className="text-xl font-bold text-gray-900">{copy.heading}</h2>
        <p className="mt-2 text-sm text-gray-600">{copy.body}</p>
      </div>
    );
  }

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
          firstName: name || undefined,
          topic: topic || undefined,
          website: '',
          kind: 'cfp_interest',
        }),
      });
      const data = (await res.json()) as {
        error?: string;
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
          {alreadyRegistered
            ? "You're already on the speaker list"
            : "We'll notify you when CFP opens"}
        </h2>
        <p className="mt-2 text-sm text-green-800">
          Watch your inbox for the call for speakers for {eventName}. First-time
          speakers are welcome.
        </p>
        <Link
          href={`/events/${eventSlug}`}
          className="mt-6 inline-flex rounded-lg bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600"
        >
          Back to event
        </Link>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8" data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
      <h2 className="text-xl font-bold text-gray-900">Notify me when CFP opens</h2>
      <p className="mt-1 text-sm text-gray-600">
        Leave your email and we&apos;ll send one note when submissions open.{' '}
        {copy.body}
      </p>

      <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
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
          <label htmlFor="speak-website">Website</label>
          <input
            type="text"
            id="speak-website"
            name="website"
            tabIndex={-1}
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="speak-name" className="mb-1 block text-sm font-medium text-gray-700">
            Name <span className="font-normal text-gray-400">(optional)</span>
          </label>
          <input
            id="speak-name"
            type="text"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
            placeholder="Your name"
          />
        </div>
        <div>
          <label htmlFor="speak-email" className="mb-1 block text-sm font-medium text-gray-700">
            Email *
          </label>
          <input
            id="speak-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
            placeholder="you@company.com"
          />
        </div>
        <div>
          <label htmlFor="speak-topic" className="mb-1 block text-sm font-medium text-gray-700">
            Topic idea <span className="font-normal text-gray-400">(optional)</span>
          </label>
          <input
            id="speak-topic"
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            maxLength={200}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
            placeholder="What might you speak about?"
          />
        </div>
        <button
          type="submit"
          disabled={isSubmitting || !email}
          className="w-full rounded-lg bg-nebula-500 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-nebula-600 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? 'Saving…' : 'Notify me when CFP opens'}
        </button>
        <p className="text-xs text-gray-500">
          Email-only for now. We never sell your address.
        </p>
      </form>
    </div>
  );
}
