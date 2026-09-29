'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { AddToCalendar } from '@/components/add-to-calendar';
import type { EventCalendarLinks } from '@/lib/event-calendar';
import { isValidInterestEmail } from '@/lib/event-interest';
import { fieldAriaInvalid, fieldDescribedBy } from '@/lib/public-form-contract';

/** Hero newsletter input. No min-width: a floor wider than the flex item overlaps the button. */
const HERO_EMAIL_INPUT =
  'min-h-11 w-full min-w-0 rounded-full border border-white/20 bg-white/10 px-5 py-3 text-base text-white placeholder:text-white/40 transition-all duration-150 focus:border-[#0055FF] focus:bg-white/15 focus:outline-none disabled:opacity-60';

const EMAIL_ID = 'hero-save-the-date-email';
const WEBSITE_ID = 'hero-save-the-date-website';
const ERROR_ID = 'hero-save-the-date-error';

/**
 * Inline save-the-date block for the hero (#2104). Posts the same payload as
 * SaveTheDateClient, reading `website` from the honeypot input. BotID already
 * covers `POST /api/events/*\/notify`; this adds no page path.
 */
export function HeroSaveTheDateForm({
  eventSlug,
  eventName,
  links,
  buttonClassName,
}: {
  eventSlug: string;
  eventName: string;
  links: EventCalendarLinks | null;
  buttonClassName: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  // Server markup ships the button disabled and the form as POST: submitting
  // before hydration must never send the email as a GET query string (#2110 r1).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting || done) return;
    setError(null);

    const form = event.currentTarget;
    const emailInput = form.elements.namedItem('email');
    const websiteInput = form.elements.namedItem('website');
    if (!(emailInput instanceof HTMLInputElement) || !(websiteInput instanceof HTMLInputElement)) {
      setError('Enter your email address.');
      return;
    }

    const email = emailInput.value;
    const website = websiteInput.value;
    if (!email.trim()) {
      setError('Enter your email address.');
      return;
    }
    if (!isValidInterestEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/events/${eventSlug}/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          website,
          kind: 'save_the_date',
        }),
      });
      let data: { error?: string } = {};
      try {
        data = (await res.json()) as { error?: string };
      } catch {
        data = {};
      }
      if (!res.ok) {
        setError(data.error || 'Something went wrong. Please try again.');
        return;
      }
      setDone(true);
    } catch {
      setError('Failed to submit. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div data-hero-save-the-date className="w-full">
      {done ? (
        <p role="status" className="text-base font-medium text-white">
          You&apos;re on the list.
        </p>
      ) : (
        <>
          <form
            method="post"
            onSubmit={handleSubmit}
            noValidate
            className="relative mx-auto flex w-full max-w-[440px] flex-col items-stretch gap-3 sm:flex-row sm:items-center"
          >
            {/* Out of the flex row. A zero-height item still takes width on sm:flex-row and shoves the controls off center. */}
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
              <label htmlFor={WEBSITE_ID}>Website</label>
              <input
                type="text"
                id={WEBSITE_ID}
                name="website"
                tabIndex={-1}
                autoComplete="off"
              />
            </div>
            <div className="min-w-0 w-full sm:w-auto sm:flex-1">
              <label htmlFor={EMAIL_ID} className="sr-only">
                Email
              </label>
              <input
                id={EMAIL_ID}
                name="email"
                type="email"
                required
                autoComplete="email"
                inputMode="email"
                placeholder="Enter your email"
                disabled={isSubmitting}
                aria-invalid={fieldAriaInvalid(Boolean(error))}
                aria-describedby={fieldDescribedBy({
                  invalid: Boolean(error),
                  errorId: error ? ERROR_ID : undefined,
                })}
                className={HERO_EMAIL_INPUT}
                onChange={() => {
                  if (error) setError(null);
                }}
              />
              {error ? (
                <p id={ERROR_ID} role="alert" className="mt-2 text-sm text-red-200">
                  {error}
                </p>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={!hydrated || isSubmitting}
              className={`${buttonClassName} w-full shrink-0 justify-center disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto`}
            >
              {isSubmitting ? 'Saving…' : 'Save the date'}
            </button>
          </form>
          <p className="mx-auto mt-3 max-w-xl text-xs text-white/75">
            Tickets, speakers, and schedule updates. No spam, unsubscribe anytime.
          </p>
        </>
      )}
      {links ? (
        <AddToCalendar
          links={links}
          eventName={eventName}
          tone="dark"
          className="mt-4 justify-center"
        />
      ) : null}
    </div>
  );
}
