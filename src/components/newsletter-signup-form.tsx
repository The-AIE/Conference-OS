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
 */

import { useState } from 'react';
import { ArrowRight, CheckCircle, Loader2, AlertCircle } from 'lucide-react';

export function NewsletterSignupForm() {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    setLoading(true);
    setErrorMessage(null);

    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, website: '' }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Failed to subscribe. Please try again.');
      }
      setSubmitted(true);
      setEmail('');
      setTimeout(() => setSubmitted(false), 6000);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'An unexpected error occurred.';
      setErrorMessage(message);
      setTimeout(() => setErrorMessage(null), 5000);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <form onSubmit={handleSubmit} className="mb-3 flex flex-col items-stretch gap-3 sm:flex-row">
        {/* Honeypot field — hidden from humans, filled by bots */}
        <div style={{ position: 'absolute', left: '-9999px', top: '-9999px', opacity: 0, height: 0, overflow: 'hidden' }} aria-hidden="true">
          <label htmlFor="newsletter-website">Website</label>
          <input type="text" id="newsletter-website" name="website" tabIndex={-1} autoComplete="off" />
        </div>

        <label htmlFor="newsletter-email" className="sr-only">
          Email address
        </label>
        <input
          id="newsletter-email"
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
              ? 'newsletter-error'
              : submitted
                ? 'newsletter-success'
                : undefined
          }
          className="w-full rounded-full border border-white/20 bg-white/10 px-5 py-3.5 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50 sm:flex-1"
        />
        <button
          type="submit"
          disabled={loading || submitted}
          className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#0055FF] px-7 py-3.5 text-base font-semibold text-white transition-colors duration-150 hover:bg-[#0044CC] active:bg-[#0033AA] disabled:opacity-50 sm:w-auto"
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
              Subscribe
              <ArrowRight size={18} aria-hidden="true" />
            </>
          )}
        </button>
      </form>

      {submitted && (
        <p id="newsletter-success" role="status" className="mb-4 text-sm text-green-400">
          <CheckCircle size={14} className="-mt-0.5 mr-1.5 inline" aria-hidden="true" />
          You&rsquo;re subscribed!
        </p>
      )}
      {errorMessage && (
        <p id="newsletter-error" role="alert" className="mb-4 text-sm text-red-400">
          <AlertCircle size={14} className="-mt-0.5 mr-1.5 inline" aria-hidden="true" />
          {errorMessage}
        </p>
      )}
    </div>
  );
}
