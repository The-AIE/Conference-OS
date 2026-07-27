/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

/*
 * NewsletterSignupForm: pill email input + button, honeypot spam guard,
 * posts to /api/subscribe. Matches allthingsai.org's HeroSection /
 * NetworkSection subscribe form treatment.
 *
 * Optional eventSlug scopes the capture to an event and lets the API push
 * to that event's Beehiiv publication when configured (#720).
 */

import { useState } from 'react';
import { ArrowRight, CheckCircle, Loader2, AlertCircle } from 'lucide-react';

export type NewsletterSignupFormProps = {
  /** When set, subscribe is scoped to this event (Beehiiv list resolution). */
  eventSlug?: string;
  /** Submit button label. */
  buttonLabel?: string;
  /** Compact styling for the event hero. */
  variant?: 'default' | 'hero';
  className?: string;
};

export function NewsletterSignupForm({
  eventSlug,
  buttonLabel = 'Subscribe',
  variant = 'default',
  className = '',
}: NewsletterSignupFormProps = {}) {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const idPrefix = eventSlug
    ? `newsletter-${eventSlug.replace(/[^a-z0-9-]/gi, '-')}`
    : 'newsletter';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          website: '',
          ...(eventSlug ? { eventSlug } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Failed to subscribe. Please try again.');
      }
      setSubmitted(true);
      setEmail('');
      setStatusMessage(
        typeof result.warning === 'string' && result.warning.trim()
          ? result.warning
          : "You're subscribed!"
      );
      setTimeout(() => {
        setSubmitted(false);
        setStatusMessage(null);
      }, 6000);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'An unexpected error occurred.';
      setErrorMessage(message);
      setTimeout(() => setErrorMessage(null), 5000);
    } finally {
      setLoading(false);
    }
  };

  const isHero = variant === 'hero';

  return (
    <div className={className}>
      <form
        onSubmit={handleSubmit}
        className={
          isHero
            ? 'flex w-full max-w-xl flex-col items-stretch gap-3 sm:flex-row'
            : 'mb-3 flex flex-col items-stretch gap-3 sm:flex-row'
        }
      >
        {/* Honeypot field — hidden from humans, filled by bots */}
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
          <label htmlFor={`${idPrefix}-website`}>Website</label>
          <input
            type="text"
            id={`${idPrefix}-website`}
            name="website"
            tabIndex={-1}
            autoComplete="off"
          />
        </div>

        <label htmlFor={`${idPrefix}-email`} className="sr-only">
          Email address
        </label>
        <input
          id={`${idPrefix}-email`}
          type="email"
          name="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Enter your email"
          required
          autoComplete="email"
          inputMode="email"
          disabled={loading}
          aria-invalid={errorMessage ? true : undefined}
          aria-describedby={
            errorMessage
              ? `${idPrefix}-error`
              : statusMessage
                ? `${idPrefix}-success`
                : undefined
          }
          className={
            isHero
              ? 'w-full rounded-full border border-white/20 bg-white/10 px-5 py-3 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50 sm:min-w-[14rem] sm:flex-1'
              : 'w-full rounded-full border border-white/20 bg-white/10 px-5 py-3.5 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50 sm:flex-1'
          }
        />
        <button
          type="submit"
          disabled={loading || submitted}
          className={
            isHero
              ? 'inline-flex w-full items-center justify-center gap-2 rounded-full border border-white/30 bg-white/10 px-6 py-3 text-base font-semibold text-white transition-colors duration-150 hover:bg-white/15 active:bg-white/20 disabled:opacity-50 sm:w-auto sm:whitespace-nowrap'
              : 'inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#0055FF] px-7 py-3.5 text-base font-semibold text-white transition-colors duration-150 hover:bg-[#0044CC] active:bg-[#0033AA] disabled:opacity-50 sm:w-auto'
          }
        >
          {loading ? (
            <>
              <Loader2 size={18} className="animate-spin" aria-hidden="true" />
              Subscribing...
            </>
          ) : submitted ? (
            <>
              <CheckCircle size={18} aria-hidden="true" />
              You&rsquo;re in!
            </>
          ) : (
            <>
              {buttonLabel}
              <ArrowRight size={18} aria-hidden="true" />
            </>
          )}
        </button>
      </form>

      {statusMessage && (
        <p
          id={`${idPrefix}-success`}
          role="status"
          className={`text-sm text-green-400 ${isHero ? 'mt-3' : 'mb-4'}`}
        >
          <CheckCircle size={14} className="-mt-0.5 mr-1.5 inline" aria-hidden="true" />
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p
          id={`${idPrefix}-error`}
          role="alert"
          className={`text-sm text-red-400 ${isHero ? 'mt-3' : 'mb-4'}`}
        >
          <AlertCircle size={14} className="-mt-0.5 mr-1.5 inline" aria-hidden="true" />
          {errorMessage}
        </p>
      )}
    </div>
  );
}
