'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { transferTicket } from '../actions';

interface TransferClientProps {
  eventSlug: string;
  eventName: string;
  ticketTypeName: string;
  token: string;
  cutoffLabel: string;
  currentAttendee: {
    firstName: string;
    lastName: string;
  };
}

export default function TransferClient({
  eventSlug,
  eventName,
  ticketTypeName,
  token,
  cutoffLabel,
  currentAttendee,
}: TransferClientProps) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailWarning, setEmailWarning] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    setEmailWarning(null);
    const result = await transferTicket({
      eventSlug,
      token,
      firstName,
      lastName,
      email,
    });
    setIsSubmitting(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setEmailWarning(result.data?.emailWarning || null);
    setCompleted(true);
  }

  if (completed) {
    return (
      <div className="rounded-2xl border border-green-200 bg-white p-8 text-center shadow-sm">
        <CheckCircle2 className="mx-auto h-14 w-14 text-green-600" />
        <h1 className="mt-4 text-3xl font-bold text-gray-950">Ticket transferred</h1>
        <p className="mt-3 text-gray-600">
          The attendee details and QR credential have been updated.
        </p>
        {emailWarning && (
          <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" role="status">
            {emailWarning}
          </p>
        )}
        <Link
          href={`/events/${eventSlug}`}
          className="mt-6 inline-flex rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white hover:bg-nebula-700"
        >
          Back to event
        </Link>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
      <p className="text-sm font-semibold uppercase tracking-wide text-nebula-700">
        {eventName}
      </p>
      <h1 className="mt-2 text-3xl font-bold text-gray-950">Transfer this ticket</h1>
      <p className="mt-3 text-gray-600">
        Reassign the {ticketTypeName} ticket from{' '}
        <span className="font-semibold text-gray-900">
          {currentAttendee.firstName} {currentAttendee.lastName}
        </span>{' '}
        to a new attendee. The old QR credential will stop working immediately.
      </p>
      <p className="mt-2 text-sm text-gray-500">Transfer deadline: {cutoffLabel}</p>

      <form onSubmit={handleSubmit} className="mt-8 space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="block text-sm font-medium text-gray-800">
            New attendee first name
            <input
              required
              autoComplete="given-name"
              maxLength={100}
              value={firstName}
              onChange={(event) => setFirstName(event.target.value)}
              className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-950 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-200"
            />
          </label>
          <label className="block text-sm font-medium text-gray-800">
            New attendee last name
            <input
              required
              autoComplete="family-name"
              maxLength={100}
              value={lastName}
              onChange={(event) => setLastName(event.target.value)}
              className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-950 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-200"
            />
          </label>
        </div>
        <label className="block text-sm font-medium text-gray-800">
          New attendee email
          <input
            required
            type="email"
            autoComplete="email"
            maxLength={320}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-950 focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-200"
          />
        </label>

        <div className="rounded-lg bg-amber-50 p-4 text-sm text-amber-950">
          This action is immediate. The current attendee and new attendee will both
          receive confirmation emails.
        </div>
        {error && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white hover:bg-nebula-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {isSubmitting ? 'Transferring…' : 'Confirm ticket transfer'}
        </button>
      </form>
    </div>
  );
}
