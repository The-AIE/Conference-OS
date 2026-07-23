'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  formatSlotSummary,
  isNeedFull,
} from '@/lib/volunteers-core';
import {
  allTimesInZoneLabel,
  tzDateTimeWithZone,
} from '@/lib/format-time';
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
  eligibilityNote,
  deadlineLabel,
  perks,
}: {
  eventSlug: string;
  eventName: string;
  timezone: string;
  needs: PublicNeed[];
  eligibilityNote?: string | null;
  deadlineLabel?: string | null;
  perks?: string[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [needId, setNeedId] = useState(needs[0]?.id ?? '');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');

  const selected = needs.find((n) => n.id === needId) ?? null;
  const selectedFull = selected
    ? isNeedFull(selected.activeCount, selected.slotsNeeded)
    : true;

  const onSubmit = (e: React.FormEvent) => {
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
      });
      if (!result.success) {
        setError(result.error || 'Sign-up failed');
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
      router.refresh();
    });
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900">
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:px-8">
        <header className="mb-10 text-center">
          <h1 className="text-3xl sm:text-4xl font-bold text-slate-900 dark:text-white">
            Volunteer at {eventName}
          </h1>
          <p className="mt-3 text-slate-600 dark:text-slate-300">
            Pick a role below and sign up. Organizers will follow up with
            details.
          </p>
          {needs.some((need) => need.startTime) && (
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
              {allTimesInZoneLabel(
                timezone,
                needs.find((need) => need.startTime)?.startTime
              )}
            </p>
          )}
        </header>

        {(eligibilityNote || (perks && perks.length > 0)) && (
          <section
            className="mb-10 grid gap-6 sm:grid-cols-2"
            aria-label="Volunteer program details"
          >
            {eligibilityNote && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-5">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Eligibility
                </h2>
                <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">
                  {eligibilityNote}
                </p>
                {deadlineLabel && (
                  <p className="mt-3 text-sm text-slate-700 dark:text-slate-300">
                    <span className="font-medium text-slate-900 dark:text-white">
                      Sign-up deadline:
                    </span>{' '}
                    {deadlineLabel}
                  </p>
                )}
              </div>
            )}
            {perks && perks.length > 0 && (
              <div className="rounded-lg border border-nebula-200 dark:border-blue-900 bg-nebula-50 dark:bg-blue-900/20 p-5">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  What you get
                </h2>
                <ul className="mt-2 space-y-2 text-sm text-slate-700 dark:text-slate-300">
                  {perks.map((perk) => (
                    <li key={perk} className="flex items-start gap-2">
                      <span className="mt-0.5 text-nebula-600 dark:text-blue-400" aria-hidden>
                        ✓
                      </span>
                      <span>{perk}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        <section className="mb-10 space-y-4" aria-label="Open volunteer needs">
          {needs.map((need) => {
            const full = isNeedFull(need.activeCount, need.slotsNeeded);
            return (
              <article
                key={need.id}
                className={`rounded-lg border p-5 ${
                  full
                    ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 opacity-80'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                    {need.title}
                  </h2>
                  <span className="text-sm tabular-nums text-slate-600 dark:text-slate-400">
                    {formatSlotSummary(need.activeCount, need.slotsNeeded)}
                    {full ? ' · Full' : ''}
                  </span>
                </div>
                {need.description && (
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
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
        </section>

        <section
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 shadow-sm"
          aria-labelledby="volunteer-signup-heading"
        >
          <h2
            id="volunteer-signup-heading"
            className="text-xl font-semibold text-slate-900 dark:text-white mb-4"
          >
            Sign up
          </h2>

          {error && (
            <div
              role="alert"
              className="mb-4 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200"
            >
              {error}
            </div>
          )}
          {success && (
            <div
              role="status"
              className="mb-4 rounded-md border border-green-300 dark:border-green-800 bg-green-50 dark:bg-green-950/40 px-4 py-3 text-sm text-green-800 dark:text-green-200"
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

            <button
              type="submit"
              disabled={isPending || selectedFull || !needId}
              className="w-full sm:w-auto rounded-md bg-nebula-600 hover:bg-nebula-700 px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isPending ? 'Submitting…' : 'Sign up to volunteer'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
