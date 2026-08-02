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
 *
 * #841: adopts the shared public form error contract (aria-invalid,
 * describedby, role=alert, double-submit guard, error classification).
 */

import { useState } from 'react';
import { ArrowRight, CheckCircle, Loader2, AlertCircle } from 'lucide-react';
import {
  canSubmitForm,
  classifyPublicFormError,
  fieldAriaInvalid,
  fieldDescribedBy,
  fieldErrorId,
  formAlertId,
  submitButtonAccessibleLabel,
} from '@/lib/public-form-contract';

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
  const [emailInvalid, setEmailInvalid] = useState(false);

  const idPrefix = eventSlug
    ? `newsletter-${eventSlug.replace(/[^a-z0-9-]/gi, '-')}`
    : 'newsletter';
  const emailErrId = fieldErrorId(idPrefix, 'email');
  const formErrId = formAlertId(idPrefix);
  const successId = `${idPrefix}-success`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitForm({ loading, submitted })) return;

    const trimmed = email.trim();
    if (!trimmed) {
      setEmailInvalid(true);
      setErrorMessage('Email is required.');
      // Focus the invalid field (#841 focus management).
      if (typeof document !== 'undefined') {
        document.getElementById(`${idPrefix}-email`)?.focus();
      }
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setEmailInvalid(false);

    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: trimmed,
          website: '',
          ...(eventSlug ? { eventSlug } : {}),
        }),
      });
      let result: { error?: string; warning?: string; redirectUrl?: string } = {};
      try {
        result = (await response.json()) as {
          error?: string;
          warning?: string;
          redirectUrl?: string;
        };
      } catch {
        result = {};
      }
      if (!response.ok) {
        throw new Error(result.error || 'Failed to subscribe. Please try again.');
      }
      setSubmitted(true);
      setEmail('');

      // #79: an event that configured a Beehiiv signup flow for this entry
      // point sends back a redirect target — the server has already
      // validated it (normalizeOptionalHttpUrl, public HTTPS hostname
      // only), so navigate there instead of showing the inline
      // confirmation. `warning` (sync temporarily unavailable) always
      // wins over a redirect since it means Beehiiv itself is unreachable
      // right now, not something the signup flow could act on anyway.
      if (
        !result.warning &&
        typeof result.redirectUrl === 'string' &&
        result.redirectUrl &&
        typeof window !== 'undefined'
      ) {
        window.location.href = result.redirectUrl;
        return;
      }

      setStatusMessage(
        typeof result.warning === 'string' && result.warning.trim()
          ? result.warning
          : "You're subscribed!",
      );
      setTimeout(() => {
        setSubmitted(false);
        setStatusMessage(null);
      }, 6000);
    } catch (err) {
      const classified = classifyPublicFormError(err, {
        validationMessageIncludes: /email|required|invalid/i,
      });
      setErrorMessage(classified.message);
      if (classified.kind === 'validation') {
        setEmailInvalid(true);
        if (typeof document !== 'undefined') {
          document.getElementById(`${idPrefix}-email`)?.focus();
        }
      } else if (typeof document !== 'undefined') {
        document.getElementById(formErrId)?.focus();
      }
      setTimeout(() => setErrorMessage(null), 5000);
    } finally {
      setLoading(false);
    }
  };

  const isHero = variant === 'hero';
  const showFieldError = emailInvalid && Boolean(errorMessage);
  const buttonLabelText = submitButtonAccessibleLabel(
    { loading, submitted },
    {
      idle: buttonLabel,
      loading: 'Subscribing...',
      submitted: "You're in!",
    },
  );

  return (
    <div className={className}>
      <form
        onSubmit={handleSubmit}
        noValidate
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
          Email address (required)
        </label>
        <input
          id={`${idPrefix}-email`}
          type="email"
          name="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (emailInvalid) setEmailInvalid(false);
          }}
          placeholder="Enter your email"
          required
          autoComplete="email"
          inputMode="email"
          disabled={loading}
          aria-invalid={fieldAriaInvalid(showFieldError)}
          aria-describedby={fieldDescribedBy({
            invalid: showFieldError,
            errorId: showFieldError ? emailErrId : undefined,
            helpId: statusMessage ? successId : undefined,
          })}
          className={
            isHero
              ? 'w-full rounded-full border border-white/20 bg-white/10 px-5 py-3 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50 sm:min-w-[14rem] sm:flex-1'
              : 'w-full rounded-full border border-white/20 bg-white/10 px-5 py-3.5 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50 sm:flex-1'
          }
        />
        <button
          type="submit"
          disabled={!canSubmitForm({ loading, submitted })}
          aria-label={buttonLabelText}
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
          id={successId}
          role="status"
          className={`text-sm text-green-400 ${isHero ? 'mt-3' : 'mb-4'}`}
        >
          <CheckCircle size={14} className="-mt-0.5 mr-1.5 inline" aria-hidden="true" />
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p
          id={showFieldError ? emailErrId : formErrId}
          role="alert"
          tabIndex={-1}
          className={`text-sm text-red-400 ${isHero ? 'mt-3' : 'mb-4'}`}
        >
          <AlertCircle size={14} className="-mt-0.5 mr-1.5 inline" aria-hidden="true" />
          {errorMessage}
        </p>
      )}
    </div>
  );
}
