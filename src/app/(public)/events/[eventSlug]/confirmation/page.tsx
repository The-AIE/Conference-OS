/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { applyDiscountCents, formatCentsUsd } from '@/lib/ticket-price';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { format } from 'date-fns';
import { CheckCircle, Calendar, MapPin, Ticket, Mail } from 'lucide-react';
import RequestTransferLink from './request-transfer-link';
import ContactVerification from './contact-verification';
import { isAutomaticFreeConfirmationEligible } from '@/lib/registration-verify-server';
import { isResendConfigured } from '@/lib/resend';
import { isTwilioConfigured } from '@/lib/twilio';
import { verifyConfirmationToken } from '@/lib/confirmation-token';
import { canAccessRegistrationAsOwner } from '@/lib/registration-verify';
import { actorVerifiedEmails } from '@/lib/identity/verified-emails';
import { resolveCurrentIdentity, getCurrentSubject } from '@/lib/auth';
import {
  formatEventDateInTimeZone,
  formatTicketRefundTransferDeadline,
  refundTransferDeadlineInstant,
} from '@/lib/ticket-refund-deadline';
import { isTransferDeadlineOpen } from '@/lib/ticket-transfer';

interface ConfirmationPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
  searchParams: Promise<{
    /**
     * Signed confirmation capability (preferred). Bare registration IDs are
     * not secrets and must not alone unlock attendee PII.
     */
    token?: string;
    /** @deprecated Prefer token= — only honored for the authenticated owner. */
    registrationId?: string;
    /** @deprecated Prefer token= — only honored for the authenticated owner. */
    orderId?: string;
  }>;
}

function transferWindowIsOpen(cutoff: Date, now = new Date()): boolean {
  return isTransferDeadlineOpen(cutoff, now);
}

function OrderNotFoundState({
  eventSlug,
  eventName,
  supportEmail,
}: {
  eventSlug: string;
  eventName?: string | null;
  supportEmail?: string | null;
}) {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-2xl flex-col items-center justify-center px-4 py-20 text-center">
      <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-amber-100">
        <Ticket className="h-8 w-8 text-amber-700" aria-hidden />
      </div>
      <h1 className="mb-2 text-3xl font-bold text-gray-900">
        We couldn&apos;t find this order
      </h1>
      <p className="mb-2 max-w-md text-gray-600">
        The confirmation link may be incomplete, expired, or for a different
        event
        {eventName ? ` than ${eventName}` : ''}. Your registration is not lost
        if you completed checkout — check your email for the original
        confirmation.
      </p>
      {supportEmail && (
        <p className="mb-8 text-sm text-gray-500">
          Need help?{' '}
          <a
            href={`mailto:${supportEmail}`}
            className="font-medium text-nebula-600 hover:text-nebula-700"
          >
            {supportEmail}
          </a>
        </p>
      )}
      {!supportEmail && <div className="mb-8" />}
      <div className="flex flex-col gap-3 sm:flex-row">
        <Link
          href={`/events/${eventSlug}`}
          className="inline-flex items-center justify-center rounded-full bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600"
        >
          Back to event
        </Link>
        <Link
          href={`/events/${eventSlug}/register`}
          className="inline-flex items-center justify-center rounded-full border border-gray-300 px-6 py-3 text-sm font-semibold text-gray-800 hover:bg-gray-50"
        >
          Register again
        </Link>
      </div>
    </div>
  );
}

export default async function ConfirmationPage({
  params,
  searchParams,
}: ConfirmationPageProps) {
  const { eventSlug } = await params;
  const { token, registrationId, orderId } = await searchParams;

  const eventMeta = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, supportEmail: true, slug: true },
  });
  // Return a real 404 for an unknown event. For a known event with an unknown order, show a recovery
  // state so checkout returns do not look like a broken route.
  if (!eventMeta) {
    notFound();
  }

  // Resolve registration via signed capability token (preferred) or
  // authenticated ownership of a bare id. Anonymous bare IDs are rejected.
  let lookupId: string | null = null;
  const capability = token?.trim()
    ? verifyConfirmationToken(token.trim(), eventSlug)
    : null;
  if (capability) {
    lookupId = capability.rid;
  } else {
    const bareId = (registrationId || orderId || '').trim();
    if (bareId) {
      let userId: string | null = null;
      try {
        userId = await getCurrentSubject();
      } catch {
        // Identity-unknown cannot prove ownership of a bare id.
        userId = null;
      }
      if (userId) {
        const owned = await prisma.registration.findFirst({
          where: {
            id: bareId,
            event: { slug: eventSlug },
            clerkUserId: userId,
          },
          select: { id: true },
        });
        if (owned) lookupId = owned.id;
      }
    }
  }

  if (!lookupId) {
    return (
      <OrderNotFoundState
        eventSlug={eventSlug}
        eventName={eventMeta.name}
        supportEmail={eventMeta.supportEmail}
      />
    );
  }

  const registration = await prisma.registration.findUnique({
    where: { id: lookupId },
    include: {
      event: {
        include: {
          venue: true,
        },
      },
      ticketType: true,
      discountCode: true,
    },
  });

  if (
    !registration ||
    registration.event.slug !== eventSlug ||
    (capability && (capability.tc ?? 0) !== (registration.transferCount ?? 0))
  ) {
    return (
      <OrderNotFoundState
        eventSlug={eventSlug}
        eventName={eventMeta.name}
        supportEmail={eventMeta.supportEmail}
      />
    );
  }

  if (registration.status === 'PENDING') {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center">
        <div className="mx-auto mb-6 flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-nebula-100">
          <Ticket className="h-8 w-8 text-nebula-600" />
        </div>
        <h1 className="mb-2 text-3xl font-bold text-gray-900">
          Payment processing…
        </h1>
        <p className="mb-8 text-gray-600">
          We&apos;re confirming your payment. This usually takes a few seconds —
          refresh this page shortly to check your registration status.
        </p>
        <Link
          href={`/events/${eventSlug}`}
          className="inline-flex items-center gap-2 rounded-full bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600"
        >
          Back to event
        </Link>
      </div>
    );
  }

  if (registration.status !== 'CONFIRMED') {
    return (
      <OrderNotFoundState
        eventSlug={eventSlug}
        eventName={registration.event.name}
        supportEmail={registration.event.supportEmail}
      />
    );
  }

  const identity = await resolveCurrentIdentity().catch(() => null);
  const actor = identity?.status === 'ok' && identity.actor?.id === identity.subject ? identity.actor : null;
  const canManage = canAccessRegistrationAsOwner({
    registrationClerkUserId: registration.clerkUserId, registrationEmail: registration.email,
    actorClerkUserId: actor?.id ?? null, actorVerifiedEmails: actorVerifiedEmails(actor),
    hasAnonymousOwnerProof: Boolean(capability) && (identity?.status === 'unauthenticated' || identity?.status === 'unconfigured'),
  });

  const ticketPrice = registration.ticketType.price;
  // Use the shared discount helper to round the recalculated receipt total to cents. Derive savings
  // from that total so subtotal minus discount equals the displayed total.
  const finalPrice = applyDiscountCents(ticketPrice, registration.discountCode);
  const discountAmount = ticketPrice - finalPrice;
  // Format the event date and refund deadline in the same event timezone so their displayed interval
  // stays consistent.
  const eventStartDate =
    formatEventDateInTimeZone(
      registration.event.startDate,
      registration.event.timezone
    ) ?? format(registration.event.startDate, 'MMMM d, yyyy');
  const refundDeadlineLabel = formatTicketRefundTransferDeadline(
    registration.event.startDate,
    registration.event.timezone
  );
  const transferCutoff = refundTransferDeadlineInstant(
    registration.event.startDate,
    registration.event.timezone
  );
  const canRequestTransfer =
    registration.event.ticketTransfersEnabled &&
    transferCutoff &&
    transferWindowIsOpen(transferCutoff) &&
    !registration.checkInAt;
  const transferCutoffLabel = canRequestTransfer
    ? new Intl.DateTimeFormat('en-US', {
        dateStyle: 'long',
        timeStyle: 'short',
        timeZone: registration.event.timezone,
      }).format(transferCutoff)
    : null;

  return (
    <div className="min-h-screen bg-gradient-to-br from-nebula-50 to-rocket-50 flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-2xl">
        {/* Confirmation Header */}
        <div className="text-center mb-12">
          <div className="flex justify-center mb-6">
            <CheckCircle className="h-16 w-16 text-green-600" />
          </div>
          <h1 className="text-4xl font-bold text-gray-900 mb-2">
            Registration Confirmed!
          </h1>
          <p className="text-lg text-gray-600">
            Thank you for registering for {registration.event.name}
          </p>
        </div>

        {/* Confirmation Details Card */}
        <div className="bg-white rounded-lg shadow-lg p-8 mb-8">
          {/* Attendee Information */}
          <div className="mb-8 pb-8 border-b border-gray-200">
            <h2 className="text-xl font-semibold text-gray-900 mb-6">
              Attendee Information
            </h2>
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <span className="text-gray-600 font-medium w-24">Name:</span>
                <span className="text-gray-900">
                  {registration.firstName} {registration.lastName}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <Mail className="h-5 w-5 text-gray-400 flex-shrink-0 w-6" />
                <div className="flex-1">
                  <span className="text-gray-600 font-medium block text-sm mb-1">
                    Email
                  </span>
                  <span className="text-gray-900">{registration.email}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Event Information */}
          <div className="mb-8 pb-8 border-b border-gray-200">
            <h2 className="text-xl font-semibold text-gray-900 mb-6">
              Event Details
            </h2>
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <Ticket className="h-5 w-5 text-nebula-600 flex-shrink-0 mt-1" />
                <div>
                  <p className="text-sm font-medium text-gray-600">Event</p>
                  <p className="text-gray-900 font-medium">
                    {registration.event.name}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Calendar className="h-5 w-5 text-nebula-600 flex-shrink-0 mt-1" />
                <div>
                  <p className="text-sm font-medium text-gray-600">Date</p>
                  <p className="text-gray-900">{eventStartDate}</p>
                </div>
              </div>

              {registration.event.venue && (
                <div className="flex items-start gap-3">
                  <MapPin className="h-5 w-5 text-nebula-600 flex-shrink-0 mt-1" />
                  <div>
                    <p className="text-sm font-medium text-gray-600">Location</p>
                    <p className="text-gray-900">
                      {registration.event.venue.name}
                    </p>
                    <p className="text-sm text-gray-600">
                      {registration.event.venue.city}, {registration.event.venue.state}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Ticket Information */}
          <div className="mb-8 pb-8 border-b border-gray-200">
            <h2 className="text-xl font-semibold text-gray-900 mb-6">
              Ticket Details
            </h2>
            <div className="bg-gray-50 rounded-lg p-6">
              <div className="flex items-center justify-between mb-4">
                <span className="text-gray-700 font-medium">
                  {registration.ticketType.name}
                </span>
                <span className="text-lg font-semibold text-gray-900">
                  {formatCentsUsd(ticketPrice)}
                </span>
              </div>

              {registration.discountCode && (
                <>
                  <div className="flex items-center justify-between mb-4 text-green-600">
                    <span>
                      Discount ({registration.discountCode.code})
                      {registration.discountCode.discountPercent && (
                        <span> - {registration.discountCode.discountPercent}% off</span>
                      )}
                      {registration.discountCode.discountAmount && (
                        <span>
                          {' '}
                          - {formatCentsUsd(registration.discountCode.discountAmount)} off
                        </span>
                      )}
                    </span>
                    <span>-{formatCentsUsd(discountAmount)}</span>
                  </div>
                  <div className="border-t border-gray-200 pt-4" />
                </>
              )}

              <div className="flex items-center justify-between">
                <span className="text-lg font-semibold text-gray-900">Total</span>
                <span className="text-2xl font-bold text-green-600">
                  {formatCentsUsd(finalPrice)}
                </span>
              </div>
            </div>
          </div>

          {/* Confirmation Number */}
          <div>
            <h2 className="text-xl font-semibold text-gray-900 mb-6">
              Confirmation Details
            </h2>
            <div className="bg-nebula-50 rounded-lg p-6 border border-nebula-200">
              <div className="flex items-center justify-between">
                <span className="text-gray-600 font-medium">Confirmation ID:</span>
                <span className="font-mono text-sm font-semibold text-nebula-600 break-all">
                  {registration.id}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Make the attendee's event home the primary post-registration action. */}
        <div className="flex flex-col sm:flex-row gap-4 justify-center">
          <Link
            href={`/events/${eventSlug}/me`}
            className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-8 py-3 font-semibold text-white hover:bg-nebula-600 transition-colors"
          >
            Go to your event home
          </Link>
          <Link
            href={`/events/${eventSlug}/register/karma${
              registration.id
                ? `?registrationId=${encodeURIComponent(registration.id)}`
                : ''
            }`}
            className="inline-flex items-center justify-center rounded-lg border-2 border-amber-300 bg-amber-50 px-8 py-3 font-semibold text-amber-950 hover:bg-amber-100 transition-colors"
          >
            Grow your karma
          </Link>
          <Link
            href={`/events/${eventSlug}/schedule`}
            className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-8 py-3 font-semibold text-gray-700 hover:bg-gray-50 transition-colors"
          >
            View Schedule
          </Link>
        </div>

        {canManage ? <ContactVerification
          eventSlug={eventSlug}
          registrationId={registration.id}
          confirmationToken={capability ? token?.trim() ?? null : null}
          initial={{
            email: registration.email,
            phone: registration.phone,
            smsConsent: registration.smsConsent === true,
            emailVerified: Boolean(registration.emailVerifiedAt),
            confirmAfterVerification: isAutomaticFreeConfirmationEligible({
              ...registration, tokenEventId: registration.eventId,
            }),
            phoneVerified: Boolean(registration.phoneVerifiedAt),
            resendConfigured: isResendConfigured(),
            twilioConfigured: isTwilioConfigured(),
          }}
        /> : (
          <p role="status" className="mt-8 rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">
            To verify contact details or request a ticket transfer, sign out and reopen this confirmation link, or sign in with the registration account or a verified email that matches the registration.
          </p>
        )}

        {canManage && transferCutoffLabel && (
          <RequestTransferLink
            eventSlug={eventSlug}
            registrationId={registration.id}
            confirmationToken={capability ? token?.trim() ?? null : null}
            cutoffLabel={transferCutoffLabel}
          />
        )}

        {/* Show ticket delivery guidance and the refund policy to clarify the purchase terms. */}
        <div className="mt-12 text-center">
          <p className="text-gray-600">
            Save your confirmation ID. If your ticket email doesn&apos;t arrive,
            contact the event organizer with that ID.
          </p>
          <p className="mt-3 text-sm text-gray-500">
            Refunds and transfers are subject to our{' '}
            <Link
              href="/refunds"
              className="font-medium text-nebula-600 underline hover:text-nebula-700"
            >
              refund policy
            </Link>
            {refundDeadlineLabel ? ` through ${refundDeadlineLabel}` : ''}
            .
          </p>
        </div>
      </div>
    </div>
  );
}
