/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

/*
 * Public contact form (#1123): email + category dropdown, optional name/message,
 * honeypot spam guard, posts to /api/public/contact. Follows NewsletterSignupForm
 * conventions (public-form-contract a11y, double-submit guard, rate-limit UX).
 */

import { useRef, useState } from 'react';
import { ArrowRight, CheckCircle, Loader2, AlertCircle } from 'lucide-react';
import {
  CONTACT_CATEGORIES,
  type ContactCategory,
} from '@/lib/contact-form-core';
import {
  canSubmitForm,
  classifyPublicFormError,
  fieldAriaInvalid,
  fieldDescribedBy,
  fieldErrorId,
  formAlertId,
  submitButtonAccessibleLabel,
} from '@/lib/public-form-contract';

export type ContactFormProps = {
  className?: string;
  /** When false, hide the optional message field (compact footer). Default true. */
  showMessage?: boolean;
};

export function ContactForm({
  className = '',
  showMessage = true,
}: ContactFormProps = {}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ContactCategory | ''>('');
  const [message, setMessage] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [categoryInvalid, setCategoryInvalid] = useState(false);
  const submissionIdsRef = useRef<Map<string, string>>(new Map());

  const idPrefix = 'contact';
  const emailErrId = fieldErrorId(idPrefix, 'email');
  const categoryErrId = fieldErrorId(idPrefix, 'category');
  const formErrId = formAlertId(idPrefix);
  const successId = `${idPrefix}-success`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitForm({ loading, submitted })) return;

    const website = String(
      new FormData(e.currentTarget as HTMLFormElement).get('website') ?? '',
    );
    const trimmedEmail = email.trim();
    let hasClientError = false;

    if (!trimmedEmail) {
      setEmailInvalid(true);
      setErrorMessage('Email is required.');
      hasClientError = true;
      if (typeof document !== 'undefined') {
        document.getElementById(`${idPrefix}-email`)?.focus();
      }
    }

    if (!category) {
      setCategoryInvalid(true);
      if (!hasClientError) {
        setErrorMessage('Please select a category.');
        if (typeof document !== 'undefined') {
          document.getElementById(`${idPrefix}-category`)?.focus();
        }
      }
      hasClientError = true;
    }

    if (hasClientError) return;

    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setEmailInvalid(false);
    setCategoryInvalid(false);

    try {
      const payload = {
        email: trimmedEmail,
        category,
        name: name.trim() || undefined,
        message: showMessage && message.trim() ? message.trim() : undefined,
        website,
      };
      const payloadFingerprint = JSON.stringify(payload);
      let submissionId = submissionIdsRef.current.get(payloadFingerprint);
      if (!submissionId) {
        submissionId = crypto.randomUUID();
        submissionIdsRef.current.set(payloadFingerprint, submissionId);
      }
      const response = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          submissionId,
        }),
      });
      let result: { error?: string; success?: boolean; saved?: boolean } = {};
      try {
        result = (await response.json()) as {
          error?: string;
          success?: boolean;
          saved?: boolean;
        };
      } catch {
        result = {};
      }
      if (!response.ok || result.success !== true) {
        throw new Error(
          result.error || 'Failed to send your message. Please try again.',
        );
      }
      if (result.saved === true) {
        submissionIdsRef.current.clear();
      }
      setSubmitted(true);
      setEmail('');
      setName('');
      setCategory('');
      setMessage('');
      setStatusMessage("Thanks — we'll be in touch.");
      setTimeout(() => {
        setSubmitted(false);
        setStatusMessage(null);
      }, 6000);
    } catch (err) {
      const classified = classifyPublicFormError(err, {
        validationMessageIncludes:
          /email|required|invalid|category|select/i,
      });
      setErrorMessage(classified.message);
      if (classified.kind === 'validation') {
        if (/category|select/i.test(classified.message)) {
          setCategoryInvalid(true);
          if (typeof document !== 'undefined') {
            document.getElementById(`${idPrefix}-category`)?.focus();
          }
        } else {
          setEmailInvalid(true);
          if (typeof document !== 'undefined') {
            document.getElementById(`${idPrefix}-email`)?.focus();
          }
        }
      } else if (typeof document !== 'undefined') {
        document.getElementById(formErrId)?.focus();
      }
      setTimeout(() => setErrorMessage(null), 5000);
    } finally {
      setLoading(false);
    }
  };

  const showEmailError = emailInvalid && Boolean(errorMessage);
  const showCategoryError = categoryInvalid && Boolean(errorMessage);
  const buttonLabelText = submitButtonAccessibleLabel(
    { loading, submitted },
    {
      idle: 'Send message',
      loading: 'Sending...',
      submitted: 'Sent!',
    },
  );

  const fieldClass =
    'w-full rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50';
  const selectClass =
    'w-full rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-base text-white transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-50';

  return (
    <div className={className}>
      <form
        onSubmit={handleSubmit}
        noValidate
        className="flex flex-col gap-3"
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

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor={`${idPrefix}-email`}
              className="mb-1.5 block text-left text-xs font-medium uppercase tracking-wide text-white/55"
            >
              Email <span className="text-white/40">(required)</span>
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
              placeholder="you@example.com"
              required
              autoComplete="email"
              inputMode="email"
              disabled={loading}
              aria-invalid={fieldAriaInvalid(showEmailError)}
              aria-describedby={fieldDescribedBy({
                invalid: showEmailError,
                errorId: showEmailError ? emailErrId : undefined,
                helpId: statusMessage ? successId : undefined,
              })}
              className={fieldClass}
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-category`}
              className="mb-1.5 block text-left text-xs font-medium uppercase tracking-wide text-white/55"
            >
              Reason <span className="text-white/40">(required)</span>
            </label>
            <select
              id={`${idPrefix}-category`}
              name="category"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value as ContactCategory | '');
                if (categoryInvalid) setCategoryInvalid(false);
              }}
              required
              disabled={loading}
              aria-invalid={fieldAriaInvalid(showCategoryError)}
              aria-describedby={fieldDescribedBy({
                invalid: showCategoryError,
                errorId: showCategoryError ? categoryErrId : undefined,
              })}
              className={selectClass}
            >
              <option value="" disabled className="bg-space-900 text-white">
                Select a category…
              </option>
              {CONTACT_CATEGORIES.map((c) => (
                <option key={c} value={c} className="bg-space-900 text-white">
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor={`${idPrefix}-name`}
            className="mb-1.5 block text-left text-xs font-medium uppercase tracking-wide text-white/55"
          >
            Name <span className="text-white/40">(optional)</span>
          </label>
          <input
            id={`${idPrefix}-name`}
            type="text"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            autoComplete="name"
            disabled={loading}
            maxLength={120}
            className={fieldClass}
          />
        </div>

        {showMessage && (
          <div>
            <label
              htmlFor={`${idPrefix}-message`}
              className="mb-1.5 block text-left text-xs font-medium uppercase tracking-wide text-white/55"
            >
              Message <span className="text-white/40">(optional)</span>
            </label>
            <textarea
              id={`${idPrefix}-message`}
              name="message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="How can we help?"
              rows={3}
              disabled={loading}
              maxLength={2000}
              className={`${fieldClass} resize-y min-h-[5rem]`}
            />
          </div>
        )}

        <div className="flex justify-center sm:justify-start">
          <button
            type="submit"
            disabled={!canSubmitForm({ loading, submitted })}
            aria-label={buttonLabelText}
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#0055FF] px-7 py-3.5 text-base font-semibold text-white transition-colors duration-150 hover:bg-[#0044CC] active:bg-[#0033AA] disabled:opacity-50 sm:w-auto"
          >
            {loading ? (
              <>
                <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                Sending...
              </>
            ) : submitted ? (
              <>
                <CheckCircle size={18} aria-hidden="true" />
                Sent!
              </>
            ) : (
              <>
                Send message
                <ArrowRight size={18} aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </form>

      {statusMessage && (
        <p
          id={successId}
          role="status"
          className="mt-3 text-sm text-green-400"
        >
          <CheckCircle
            size={14}
            className="-mt-0.5 mr-1.5 inline"
            aria-hidden="true"
          />
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p
          id={
            showEmailError
              ? emailErrId
              : showCategoryError
                ? categoryErrId
                : formErrId
          }
          role="alert"
          tabIndex={-1}
          className="mt-3 text-sm text-red-400"
        >
          <AlertCircle
            size={14}
            className="-mt-0.5 mr-1.5 inline"
            aria-hidden="true"
          />
          {errorMessage}
        </p>
      )}
    </div>
  );
}
