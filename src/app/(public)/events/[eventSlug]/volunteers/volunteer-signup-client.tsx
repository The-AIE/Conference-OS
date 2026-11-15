'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useLayoutEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  allTimesInZoneLabel,
  tzDateTimeWithZone,
} from '@/lib/format-time';
import { buildRecordingPhotoReleaseText } from '@/lib/recording-release-consent';
import {
  formatSlotSummary,
  isNeedFull,
} from '@/lib/volunteers-core';
import { submitVolunteerSignup } from './actions';

export interface PublicNeed {
  id: string;
  title: string;
  description: string | null;
  slotsNeeded: number | null;
  location: string | null;
  startTime: string | null;
  endTime: string | null;
  /** Pre-formatted shift window in the event timezone (server-side). */
  shiftLabel?: string | null;
  activeCount: number;
}

const fieldClass =
  'mt-1 w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white';

export default function VolunteerSignupClient({
  eventSlug,
  eventName,
  timezone,
  needs,
}: {
  eventSlug: string;
  eventName: string;
  timezone: string;
  needs: PublicNeed[];
}) {
  const router = useRouter();
  const errorRef = useRef<HTMLDivElement>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [errorFocus, setErrorFocus] = useState(0);
  const [success, setSuccess] = useState<string | null>(null);
  const [needId, setNeedId] = useState(needs[0]?.id ?? '');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [recordingRelease, setRecordingRelease] = useState(false);
  const releaseText = buildRecordingPhotoReleaseText(
    eventName,
    'volunteer_signup',
  );

  // Focus after commit. A microtask beside setState ran before this node
  // existed, and the same message must move focus again.
  useLayoutEffect(() => {
    if (!error || errorFocus === 0) return;
    errorRef.current?.focus();
  }, [error, errorFocus]);

  const selected = needs.find((n) => n.id === needId) ?? null;
  const selectedFull = selected
    ? isNeedFull(selected.activeCount, selected.slotsNeeded)
    : true;

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await submitVolunteerSignup(eventSlug, {
        needId,
        name,
        email,
        phone: phone || null,
        notes: notes || null,
        recordingRelease,
      });
      if (!result.success) {
        setError(result.error || 'Sign-up failed');
        setErrorFocus((current) => current + 1);
        return;
      }
      setSuccess(
        `Thanks, ${name.trim()}! You're signed up${
          selected ? ` for "${selected.title}"` : ''
        }. We'll be in touch.`
      );
      setName('');
      setEmail('');
      setPhone('');
      setNotes('');
      setRecordingRelease(false);
      router.refresh();
    });
  };

  if (needs.length === 0) return null;

  return (
    <section aria-labelledby="volunteer-needs-heading">
      <h2
        id="volunteer-needs-heading"
        className="text-xl font-semibold text-slate-900 dark:text-white"
      >
        Sign up for a specific need
      </h2>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
        A published need is separate from general interest. Signing up for a
        need does not submit a general-interest application.
      </p>
      {needs.some((need) => need.startTime) && (
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          {allTimesInZoneLabel(
            timezone,
            needs.find((need) => need.startTime)?.startTime
          )}
        </p>
      )}

      <div className="mt-4 space-y-4" aria-label="Open volunteer needs">
        {needs.map((need) => {
          const full = isNeedFull(need.activeCount, need.slotsNeeded);
          return (
            <article
              key={need.id}
              className={`rounded-lg border p-5 ${
                full
                  ? 'border-slate-200 bg-slate-50 opacity-80 dark:border-slate-700 dark:bg-slate-900/50'
                  : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  {need.title}
                </h3>
                <span className="text-sm tabular-nums text-slate-600 dark:text-slate-400">
                  {formatSlotSummary(need.activeCount, need.slotsNeeded)}
                  {full ? ' · Full' : ''}
                </span>
              </div>
              {need.description && (
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">
                  {need.description}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400">
                {need.location && <span>{need.location}</span>}
                {need.startTime ? (
                  <span>
                    {tzDateTimeWithZone(need.startTime, timezone)}
                    {need.endTime
                      ? ` – ${tzDateTimeWithZone(need.endTime, timezone)}`
                      : ''}
                  </span>
                ) : (
                  need.shiftLabel && <span>{need.shiftLabel}</span>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <section
        className="mt-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800"
        aria-labelledby="volunteer-signup-heading"
      >
        <h3
          id="volunteer-signup-heading"
          className="mb-4 text-xl font-semibold text-slate-900 dark:text-white"
        >
          Sign up
        </h3>

        {error && (
          <div
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 outline-none dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
          >
            {error}
          </div>
        )}
        {success && (
          <div
            role="status"
            className="mb-4 rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-950/40 dark:text-green-200"
          >
            {success}
          </div>
        )}

        <form onSubmit={onSubmit} method="post" className="space-y-4">
          <div>
            <label
              htmlFor="volunteer-need"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Volunteer need{' '}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </label>
            <select
              id="volunteer-need"
              name="needId"
              required
              aria-required="true"
              value={needId}
              onChange={(e) => setNeedId(e.target.value)}
              className={fieldClass}
            >
              {needs.map((need) => {
                const full = isNeedFull(need.activeCount, need.slotsNeeded);
                return (
                  <option key={need.id} value={need.id} disabled={full}>
                    {need.title}
                    {full ? ' (full)' : ''}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label
              htmlFor="volunteer-name"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Name{' '}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="volunteer-name"
              name="name"
              required
              aria-required="true"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={fieldClass}
              autoComplete="name"
              maxLength={200}
            />
          </div>

          <div>
            <label
              htmlFor="volunteer-email"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Email{' '}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="volunteer-email"
              name="email"
              required
              aria-required="true"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={fieldClass}
              autoComplete="email"
              maxLength={320}
            />
          </div>

          <div>
            <label
              htmlFor="volunteer-phone"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Phone
            </label>
            <input
              id="volunteer-phone"
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={fieldClass}
              autoComplete="tel"
              maxLength={40}
            />
          </div>

          <div>
            <label
              htmlFor="volunteer-notes"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Notes
            </label>
            <textarea
              id="volunteer-notes"
              name="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className={fieldClass}
              maxLength={2000}
              placeholder="Availability, experience, or questions"
            />
          </div>

          <fieldset className="rounded-md border border-slate-200 p-4 dark:border-slate-600">
            <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-300">
              Recording &amp; photo release{' '}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </legend>
            <label
              htmlFor="volunteer-recording-release"
              className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300"
            >
              <input
                id="volunteer-recording-release"
                name="recordingRelease"
                type="checkbox"
                required
                aria-required="true"
                checked={recordingRelease}
                onChange={(e) => setRecordingRelease(e.target.checked)}
                className="mt-0.5 h-5 w-5"
              />
              <span>{releaseText}</span>
            </label>
          </fieldset>

          <button
            type="submit"
            disabled={isPending || selectedFull || !needId || !recordingRelease}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-nebula-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            {isPending ? 'Submitting…' : 'Sign up to volunteer'}
          </button>
        </form>
      </section>
    </section>
  );
}
