/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { formatEventDateInTimeZone } from '@/lib/ticket-refund-deadline';
import {
  Calendar,
  CheckCircle2,
  MapPin,
  Ticket,
  Mail,
  QrCode,
} from 'lucide-react';
import type { OnboardingPassSummary } from '@/lib/attendee-onboarding';

export function OnboardingPassCard({
  pass,
}: {
  pass: OnboardingPassSummary;
}) {
  const startLabel = formatEventDateInTimeZone(pass.startDate, pass.timezone);
  const endLabel = formatEventDateInTimeZone(pass.endDate, pass.timezone);
  const dateRange = !startLabel || !endLabel
    ? 'Check with the organizer for event dates.'
    : startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`;
  const venueLine = [pass.venueName, pass.venueCity, pass.venueState]
    .filter(Boolean)
    .join(', ');

  const quickLinks = [
    { href: `/events/${pass.eventSlug}/schedule`, label: 'Schedule' },
    { href: `/events/${pass.eventSlug}/speakers`, label: 'Speakers' },
    { href: `/events/${pass.eventSlug}/sponsors`, label: 'Sponsors' },
    {
      href: `/events/${pass.eventSlug}/confirmation?registrationId=${encodeURIComponent(pass.registrationId)}`,
      label: 'Full confirmation',
    },
    { href: '/profile', label: 'Profile' },
  ];

  return (
    <section
      aria-labelledby="onboarding-pass-heading"
      className="rounded-xl border border-nebula-200 bg-gradient-to-br from-white to-nebula-50 p-6 shadow-sm"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Your pass
          </p>
          <h2
            id="onboarding-pass-heading"
            className="mt-1 text-xl font-bold text-gray-900"
          >
            {pass.eventName}
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            Registration status:{' '}
            <span className="font-semibold text-green-700">{pass.status}</span>
          </p>
        </div>
        <div className="inline-flex items-center gap-2 rounded-full border border-nebula-200 bg-white px-3 py-1.5 text-sm font-medium text-nebula-800">
          <Ticket className="h-4 w-4" aria-hidden="true" />
          {pass.ticketTypeName}
        </div>
      </div>

      <dl className="mt-6 grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Attendee
          </dt>
          <dd className="mt-1 font-semibold text-gray-900">
            {pass.attendeeName}
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-gray-500">
            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            Email
          </dt>
          <dd className="mt-1 break-all text-gray-900">
            {pass.email}
            {pass.emailVerified ? (
              <span className="ml-2 inline-flex items-center gap-1 text-xs font-medium text-green-700">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Verified
              </span>
            ) : (
              <span className="ml-2 text-xs font-medium text-amber-700">
                Unverified
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-gray-500">
            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
            Dates
          </dt>
          <dd className="mt-1 text-gray-900">{dateRange}</dd>
        </div>
        {venueLine ? (
          <div>
            <dt className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-gray-500">
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              Venue
            </dt>
            <dd className="mt-1 text-gray-900">{venueLine}</dd>
          </div>
        ) : null}
        <div className="sm:col-span-2">
          <dt className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-gray-500">
            <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
            Confirmation / check-in code
          </dt>
          <dd className="mt-1 font-mono text-sm break-all text-nebula-800">
            {pass.qrCode}
          </dd>
          <p className="mt-1 text-xs text-gray-500">
            Registration ID: {pass.registrationId}
          </p>
        </div>
      </dl>

      <nav
        aria-label="Quick links"
        className="mt-6 flex flex-wrap gap-2 border-t border-nebula-100 pt-4"
      >
        {quickLinks.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="inline-flex items-center rounded-full border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:border-nebula-300 hover:bg-nebula-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
          >
            {link.label}
          </Link>
        ))}
      </nav>
    </section>
  );
}
